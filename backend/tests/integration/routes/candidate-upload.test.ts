import { describe, it, expect, beforeEach } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { readUsage } from '../../../src/services/budget/quotas'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader } from '../../setup/factories'

/**
 * Regression from the live-app pass: resume_url was written only after the AI
 * parse succeeded, although the file is in R2 before the 202 returns. So the
 * viewer 404'd for every candidate still processing, and for good on every
 * candidate whose processing failed.
 *
 * A blank PDF is used on purpose: the pipeline rejects it before any AI call
 * (no AI binding exists in this pool), which is also the failure case.
 */

// 863-byte blank one-page PDF (no extractable text).
const BLANK_PDF = Uint8Array.from(atob('JVBERi0xLjQKJdPr6eEKMSAwIG9iago8PC9UaXRsZSAoYmxhbmsuaHRtbCkKL0NyZWF0b3IgKE1vemlsbGEvNS4wIFwoTWFjaW50b3NoOyBJbnRlbCBNYWMgT1MgWCAxMF8xNV83XCkgQXBwbGVXZWJLaXQvNTM3LjM2IFwoS0hUTUwsIGxpa2UgR2Vja29cKSBIZWFkbGVzc0Nocm9tZS8xNTIuMC4wLjAgU2FmYXJpLzUzNy4zNikKL1Byb2R1Y2VyIChTa2lhL1BERiBtMTUyKQovQ3JlYXRpb25EYXRlIChEOjIwMjYxMDAzMTk1NjUzKzAwJzAwJykKL01vZERhdGUgKEQ6MjAyNjEwMDMxOTU2NTMrMDAnMDAnKT4+CmVuZG9iagozIDAgb2JqCjw8L0xlbmd0aCAwPj4gc3RyZWFtCgplbmRzdHJlYW0KZW5kb2JqCjIgMCBvYmoKPDwvVHlwZSAvUGFnZQovUmVzb3VyY2VzIDw8L1Byb2NTZXQgWy9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUldPj4KL01lZGlhQm94IFswIDAgNjEyIDc5Ml0KL0NvbnRlbnRzIDMgMCBSCi9UYWJzIC9TCi9QYXJlbnQgNCAwIFI+PgplbmRvYmoKNCAwIG9iago8PC9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbMiAwIFJdPj4KZW5kb2JqCjUgMCBvYmoKPDwvVHlwZSAvQ2F0YWxvZwovUGFnZXMgNCAwIFIKL1ZpZXdlclByZWZlcmVuY2VzIDw8L1R5cGUgL1ZpZXdlclByZWZlcmVuY2VzCi9EaXNwbGF5RG9jVGl0bGUgdHJ1ZT4+Pj4KZW5kb2JqCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAxNSAwMDAwMCBuIAowMDAwMDAwMzQzIDAwMDAwIG4gCjAwMDAwMDAyOTYgMDAwMDAgbiAKMDAwMDAwMDQ5OCAwMDAwMCBuIAowMDAwMDAwNTUzIDAwMDAwIG4gCnRyYWlsZXIKPDwvU2l6ZSA2Ci9Sb290IDUgMCBSCi9JbmZvIDEgMCBSPj4Kc3RhcnR4cmVmCjY3MAolJUVPRgo='), (ch) => ch.charCodeAt(0))

let token: string
let jobId: string
let companyId: string

// The same file twice on a job is refused (SYN-117), so each upload of a test
// is another file: one letter of the PDF's title changes, and the size stays
// the same. The first upload of a test is BLANK_PDF itself.
const TITLE_AT = String.fromCharCode(...BLANK_PDF).indexOf('(blank.html)') + 1
let uploads = 0
function nextPdf() {
  const pdf = BLANK_PDF.slice()
  pdf[TITLE_AT] += uploads++
  return pdf
}

beforeEach(async () => {
  uploads = 0
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  jobId = (await createJob(env.DB, makeJobData(s.companyId, s.recruiterId))).id
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
})

function queueSpy(fail = false) {
  const sent: unknown[] = []
  return { sent, queue: { send: async (m: unknown) => { if (fail) throw new Error('queue down'); sent.push(m) } } }
}

async function upload(queue: { send: (m: unknown) => Promise<void> }, over: Partial<Env> = {}, as: { token: string; jobId: string } = { token, jobId }) {
  const form = new FormData()
  form.append('jobId', as.jobId)
  form.append('file', new File([nextPdf()], 'resume.pdf', { type: 'application/pdf' }))
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request('https://test.local/api/candidates/upload', { method: 'POST', body: form, headers: authHeader(as.token) }),
    { ...env, RESUME_QUEUE: queue, ...over } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

const rowOf = (id: string) => env.DB.prepare('SELECT processing_status, processing_error, resume_url FROM candidates WHERE id = ?')
  .bind(id).first<{ processing_status: string; processing_error: string | null; resume_url: string | null }>()

describe('POST /api/candidates/upload — enqueues processing', () => {
  it('returns 202, leaves the row queued with its file recorded, and sends one process-resume message', async () => {
    const spy = queueSpy()
    const res = await upload(spy.queue)
    expect(res.status).toBe(202)
    const id = ((await res.json()) as { data: { candidateId: string } }).data.candidateId
    const row = await rowOf(id)
    expect(row?.processing_status).toBe('queued')
    expect(row?.resume_url).toBe(`resumes/${companyId}/${jobId}/${id}.pdf`)
    expect(spy.sent).toEqual([{ type: 'process-resume', candidateId: id, companyId, jobId, r2Key: row?.resume_url, fileType: 'pdf' }])
  })

  it('serves the original file while the resume is still queued', async () => {
    const res = await upload(queueSpy().queue)
    const id = ((await res.json()) as { data: { candidateId: string } }).data.candidateId
    const file = await worker.fetch(
      new Request(`https://test.local/api/candidates/${id}/resume`, { headers: authHeader(token) }),
      env as unknown as Env, createExecutionContext(),
    )
    expect(file.status).toBe(200)
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(BLANK_PDF)
  })

  // SYN-135. The R2 counters were KV writes: three for the upload, one for each
  // view. At 900 KV writes a day the quota guard answers 503 to every request.
  // This goes through the Worker, so the number is the one the guard reads.
  it('spends no KV write for an upload and two views of the file, and counts the upload once in D1', async () => {
    // The first upload makes the two rows. The upload measured below then takes the plain UPDATE,
    // as every upload but the first does: that is the path a meter that hid `meta.changes` would count twice.
    await upload(queueSpy().queue)
    await env.DB.prepare('DELETE FROM quota_usage').run()
    const counts = async () => (await env.DB.prepare('SELECT key, value FROM r2_usage ORDER BY key').all<{ key: string; value: number }>()).results
    const value = (rows: { key: string; value: number }[], prefix: string) => rows.find((r) => r.key.startsWith(prefix))?.value ?? 0
    const before = await counts()
    const res = await upload(queueSpy().queue)
    const id = ((await res.json()) as { data: { candidateId: string } }).data.candidateId
    for (let view = 0; view < 2; view++) {
      const ctx = createExecutionContext()
      const file = await worker.fetch(
        new Request(`https://test.local/api/candidates/${id}/resume`, { headers: authHeader(token) }),
        env as unknown as Env, ctx,
      )
      expect(file.status).toBe(200)
      await file.arrayBuffer()
      await waitOnExecutionContext(ctx)
    }
    expect((await readUsage(env.DB)).kv_writes).toBe(0)
    // The Worker's D1 meter wraps these statements: the counts must still move once, not twice.
    const after = await counts()
    expect(value(after, 'r2:ops:class_a:') - value(before, 'r2:ops:class_a:')).toBe(1)
    expect(value(after, 'r2:storage:bytes') - value(before, 'r2:storage:bytes')).toBe(BLANK_PDF.length)
  })

  it('returns 503 and marks the row error when the queue send fails — no row left waiting forever', async () => {
    const res = await upload(queueSpy(true).queue)
    expect(res.status).toBe(503)
    const { results } = await env.DB.prepare(`SELECT processing_status, processing_error FROM candidates WHERE job_id = ?`).bind(jobId).all()
    expect(results).toEqual([{ processing_status: 'error', processing_error: 'Could not queue the resume for processing' }])
  })

  it('marks the row error and sends nothing when storing the file fails', async () => {
    const spy = queueSpy()
    const form = new FormData()
    form.append('jobId', jobId)
    form.append('file', new File([BLANK_PDF], 'resume.pdf', { type: 'application/pdf' }))
    const ctx = createExecutionContext()
    const res = await worker.fetch(
      new Request('https://test.local/api/candidates/upload', { method: 'POST', body: form, headers: authHeader(token) }),
      { ...env, RESUME_QUEUE: spy.queue, RESUME_BUCKET: { put: async () => { throw new Error('r2 down') } } } as unknown as Env,
      ctx,
    )
    await waitOnExecutionContext(ctx)
    expect(res.status).toBeGreaterThanOrEqual(400)
    const { results } = await env.DB.prepare(`SELECT processing_status, processing_error FROM candidates WHERE job_id = ?`).bind(jobId).all()
    expect(results).toEqual([{ processing_status: 'error', processing_error: 'Could not store the uploaded file' }])
    expect(spy.sent).toEqual([])
  })

  it('still reports the original storage failure when recording it in D1 also fails', async () => {
    const spy = queueSpy()
    const form = new FormData()
    form.append('jobId', jobId)
    form.append('file', new File([BLANK_PDF], 'resume.pdf', { type: 'application/pdf' }))
    const ctx = createExecutionContext()
    // Only the error-recording UPDATE throws; other DB calls (createCandidate, etc.) pass through.
    const flakyDb = {
      prepare: (sql: string) => {
        if (sql.includes("processing_status = 'error'")) {
          return { bind: () => ({ run: async () => { throw new Error('D1 unavailable') } }) }
        }
        return env.DB.prepare(sql)
      },
    }
    const res = await worker.fetch(
      new Request('https://test.local/api/candidates/upload', { method: 'POST', body: form, headers: authHeader(token) }),
      {
        ...env,
        RESUME_QUEUE: spy.queue,
        RESUME_BUCKET: { put: async () => { throw new Error('r2 down') } },
        DB: flakyDb,
      } as unknown as Env,
      ctx,
    )
    await waitOnExecutionContext(ctx)
    expect(res.status).toBeGreaterThanOrEqual(400)
    const body = (await res.json()) as { error?: string }
    expect(body.error ?? '').not.toMatch(/D1 unavailable/)
  })
})

/**
 * SYN-046. Uploads were held back only by the request limit per IP address, so
 * one company could queue any number of resumes in a day. Each company now has
 * a daily number of uploads; it applies wherever the request limit is on.
 */
describe("POST /api/candidates/upload — a company's daily upload limit (SYN-046)", () => {
  const LIMITED = { RATE_LIMIT_ENABLED: 'true', UPLOADS_COMPANY_DAILY_LIMIT: '2' } as Partial<Env>
  const rows = (company = companyId) =>
    env.DB.prepare('SELECT COUNT(*) AS n FROM candidates WHERE company_id = ?').bind(company).first<{ n: number }>().then((r) => r!.n)

  it('boundaries: uploads up to the limit are accepted; the next one is refused with 429 and changes nothing', async () => {
    const spy = queueSpy()
    expect((await upload(spy.queue, LIMITED)).status).toBe(202)
    expect((await upload(spy.queue, LIMITED)).status).toBe(202)

    const third = await upload(spy.queue, LIMITED)
    expect(third.status).toBe(429)
    const body = (await third.json()) as { success: boolean; error: string }
    expect(body.success).toBe(false)
    expect(body.error).toMatch(/2 resumes today/)
    expect(body.error).toMatch(/00:00 UTC/)
    // No partial write: no row, no message, no file for the refused upload.
    expect(await rows()).toBe(2)
    expect(spy.sent).toHaveLength(2)
    const files = await env.RESUME_BUCKET.list({ prefix: `resumes/${companyId}/` })
    expect(files.objects).toHaveLength(2)
  })

  // The upload dialog sends a dropped batch all at once. A count that is read
  // and then written lets every file of the batch through.
  it('concurrency: ten uploads at the same moment — exactly the limit get in', async () => {
    const spy = queueSpy()
    const results = await Promise.all(Array.from({ length: 10 }, () => upload(spy.queue, LIMITED)))
    const statuses = results.map((r) => r.status).sort()
    expect(statuses.filter((s) => s === 202)).toHaveLength(2)
    expect(statuses.filter((s) => s === 429)).toHaveLength(8)
    expect(await rows()).toBe(2)
    expect(spy.sent).toHaveLength(2)
  })

  it('happy path: one company at its limit does not stop another company', async () => {
    const spy = queueSpy()
    await upload(spy.queue, LIMITED)
    await upload(spy.queue, LIMITED)
    expect((await upload(spy.queue, LIMITED)).status).toBe(429)

    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId))).id
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await upload(spy.queue, LIMITED, { token: otherToken, jobId: otherJob })).status).toBe(202)
  })

  it('positive variants: only today counts — yesterday\'s uploads do not hold a company back', async () => {
    const spy = queueSpy()
    await upload(spy.queue, LIMITED)
    await upload(spy.queue, LIMITED)
    await env.DB.prepare("UPDATE candidates SET created_at = datetime('now', '-1 day') WHERE company_id = ?").bind(companyId).run()
    expect((await upload(spy.queue, LIMITED)).status).toBe(202)
  })

  it('is off where the request limit is off (local development)', async () => {
    const spy = queueSpy()
    const off = { ...LIMITED, RATE_LIMIT_ENABLED: 'false' } as Partial<Env>
    for (let i = 0; i < 3; i++) expect((await upload(spy.queue, off)).status, `upload ${i + 1}`).toBe(202)
  })

  it('invalid input: a limit that is not a positive number means the default of 200, not "no uploads"', async () => {
    const spy = queueSpy()
    for (const bad of ['0', 'abc', '-3', '']) {
      const res = await upload(spy.queue, { RATE_LIMIT_ENABLED: 'true', UPLOADS_COMPANY_DAILY_LIMIT: bad } as Partial<Env>)
      expect(res.status, `"${bad}"`).toBe(202)
    }
  })
})
