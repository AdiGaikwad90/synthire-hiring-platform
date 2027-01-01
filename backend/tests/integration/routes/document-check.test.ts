import { describe, it, expect, beforeEach } from 'vitest'
import { env, SELF, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { jdParseKvKey } from '../../../src/services/jd/attachment'
import { RESUME_REFUSALS, JD_REFUSALS } from '../../../src/services/ai/prompts/document-kind'
import type { Env } from '../../../src/types/bindings'
import { stubAi } from '../../setup/ai-stub'
import { seedCompanyAndRecruiter, makeJobData, insertCandidate, insertInterview, seedUser, signTestToken, authHeader, setNeuronsUsedToday } from '../../setup/factories'
import { DOCX_BYTES, oversizedDocx } from '../../fixtures/docx'
import { DOCX_MAX_UNPACKED_BYTES, DOCX_TOO_LARGE_MESSAGE } from '../../../src/services/parsing/docx'

/**
 * SYN-106 at the routes: the JD upload refuses a file that is not a job
 * description, both uploads name an empty file, and a recruiter can send a
 * refused resume on anyway. Real D1, KV and R2; a stub AI (TESTING.md §1).
 */

let token: string
let companyId: string
let recruiterId: string
let jobId: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  ;({ companyId, recruiterId } = s)
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
  await setNeuronsUsedToday(env.DB, companyId, 0)
})

const DOCX = DOCX_BYTES // the mammoth stub reads any DOCX as a one-line resume
const JD = { title: 'Backend Engineer', required_skills: ['Go'] }

const ai = (kind: string) => stubAi({ kind: { type: kind }, parse: JD })

async function parseJd(bytes: Uint8Array, name: string, AI: unknown = ai('job_description').ai) {
  const form = new FormData()
  form.append('file', new File([bytes], name))
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request('https://test.local/api/jobs/parse-jd', { method: 'POST', body: form, headers: authHeader(token) }),
    { ...env, AI } as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const jdRecord = async (res: Response) => {
  const { parseId } = ((await res.json()) as { data: { parseId: string } }).data
  return JSON.parse((await env.KV_CACHE.get(jdParseKvKey(parseId))) ?? '{}') as { status: string; error?: string; result?: unknown }
}

describe('POST /api/jobs/parse-jd — SYN-106 document check', () => {
  it('parses a job description as before, after the check', async () => {
    const stub = ai('job_description')
    const record = await jdRecord(await parseJd(DOCX, 'jd.docx', stub.ai))
    expect(record).toMatchObject({ status: 'done', result: { title: 'Backend Engineer' } })
    expect(stub.calls).toMatchObject({ classify: 1, parse: 1 })
  })

  it('asks the check to lean towards "job_description" when unsure: a refused JD has no "Add anyway"', async () => {
    const stub = ai('job_description')
    await parseJd(DOCX, 'jd.docx', stub.ai)
    expect(stub.classifyPrompts[0]).toMatch(/unsure, answer "job_description"/)
  })

  it.each([
    ['resume', JD_REFUSALS.resume],
    ['multiple_resumes', JD_REFUSALS.multiple_resumes],
    ['other', JD_REFUSALS.other],
  ])('ends with the fixed sentence for a "%s", and never pays for the parse', async (kind, sentence) => {
    const stub = ai(kind)
    const record = await jdRecord(await parseJd(DOCX, 'resume.docx', stub.ai))
    expect(record).toMatchObject({ status: 'error', error: sentence })
    expect(stub.calls).toMatchObject({ classify: 1, parse: 0 })
  })

  it('names an empty file (F-12)', async () => {
    const res = await parseJd(new Uint8Array(), 'empty.pdf')
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe('The file is empty')
  })

  it('answers 422, not 500, for a file the extractor cannot read (F-15)', async () => {
    const res = await parseJd(new TextEncoder().encode('%PDF-1.4 this is not really a pdf'), 'broken.pdf')
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toMatch(/could not be read/)
  })
})

describe('POST /api/candidates/upload — F-12', () => {
  it('names an empty file', async () => {
    const form = new FormData()
    form.append('jobId', jobId)
    form.append('file', new File([new Uint8Array()], 'empty.pdf'))
    const res = await SELF.fetch('https://test.local/api/candidates/upload', { method: 'POST', body: form, headers: authHeader(token) })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe('The file is empty')
  })
})

// ── Add anyway ───────────────────────────────────────────────────────────────

/** A failed upload: refused by the document check unless `reason` says otherwise. */
async function failedUpload(opts: { reason?: string; file?: boolean; company?: string; job?: string } = {}) {
  const id = await insertCandidate(env.DB, opts.company ?? companyId, opts.job ?? jobId, 'Processing...')
  await env.DB.prepare(`UPDATE candidates SET processing_status = 'error', processing_error = ?, resume_url = ? WHERE id = ?`)
    .bind(opts.reason ?? RESUME_REFUSALS.other, opts.file === false ? null : `resumes/${companyId}/${jobId}/${id}.docx`, id).run()
  return id
}
function queueSpy(fail = false) {
  const sent: unknown[] = []
  return { sent, queue: { send: async (m: unknown) => { if (fail) throw new Error('queue down'); sent.push(m) } } }
}
async function addAnyway(id: string, queue = queueSpy().queue, t = token, DB: D1Database = env.DB) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local/api/candidates/${id}/add-anyway`, { method: 'POST', headers: authHeader(t) }),
    { ...env, DB, RESUME_QUEUE: queue } as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const rowOf = (id: string) => env.DB.prepare('SELECT processing_status, processing_error FROM candidates WHERE id = ?')
  .bind(id).first<{ processing_status: string; processing_error: string | null }>()

/**
 * SYN-128. The page of a failed upload offers "Add anyway" only when the API
 * says that it applies. The answer must be the rule that the POST uses, so
 * each case asks both: the flag, then the POST.
 */
describe('GET /api/candidates/:id — can_add_anyway says what add-anyway accepts', () => {
  const flagOf = async (id: string, t = token) => {
    const res = await SELF.fetch(`https://test.local/api/candidates/${id}`, { headers: authHeader(t) })
    expect(res.status).toBe(200)
    return ((await res.json()) as { data: { can_add_anyway?: unknown } }).data.can_add_anyway
  }

  it.each(Object.entries(RESUME_REFUSALS))('true for a stored file that the check refused (%s)', async (_kind, sentence) => {
    const id = await failedUpload({ reason: sentence })
    expect(await flagOf(id)).toBe(true)
    expect((await addAnyway(id)).status).toBe(202)
  })

  // An admin has every right of a recruiter on this page.
  it('true for an admin too, and the POST takes it from an admin', async () => {
    const admin = await seedUser(env.DB, companyId, 'admin')
    const theirs = await signTestToken(env.JWT_SECRET, { sub: admin, company_id: companyId, role: 'admin' })
    const id = await failedUpload()
    expect(await flagOf(id, theirs)).toBe(true)
    expect((await addAnyway(id, undefined, theirs)).status).toBe(202)
  })

  it('false for another failure, a refusal with no stored file, a near miss of the sentence, and a candidate', async () => {
    const cases: Record<string, string> = {
      'another reason': await failedUpload({ reason: 'The file could not be read — it may be corrupt or password-protected' }),
      'no stored file': await failedUpload({ file: false }),
      'the sentence with more text': await failedUpload({ reason: `${RESUME_REFUSALS.other} Really.` }),
      'a candidate': await insertCandidate(env.DB, companyId, jobId, 'Jane Doe'),
    }
    for (const [what, id] of Object.entries(cases)) {
      expect(await flagOf(id), what).toBe(false)
      expect((await addAnyway(id)).status, what).toBe(409)
    }
  })

  it('false again once the file was sent on, so the button does not come back', async () => {
    const id = await failedUpload()
    expect((await addAnyway(id)).status).toBe(202)
    expect(await flagOf(id)).toBe(false)
  })

  // Cannot come from the API: sending a file on clears the sentence. The flag still follows the POST's rule.
  it('false for a row that holds a refusal sentence and is not failed', async () => {
    const id = await failedUpload()
    await env.DB.prepare(`UPDATE candidates SET processing_status = 'queued' WHERE id = ?`).bind(id).run()
    expect(await flagOf(id)).toBe(false)
    expect((await addAnyway(id)).status).toBe(409)
  })

  // An interviewer opens only the candidate of an interview that is theirs, and an
  // interview needs a processed candidate: such a row is never a refused upload.
  it('false for the interviewer of a candidate', async () => {
    const id = await insertCandidate(env.DB, companyId, jobId, 'Jane Doe')
    const interviewer = await seedUser(env.DB, companyId, 'interviewer')
    await insertInterview(env.DB, { companyId, jobId, candidateId: id, interviewerId: interviewer })
    const theirs = await signTestToken(env.JWT_SECRET, { sub: interviewer, company_id: companyId, role: 'interviewer' })
    expect(await flagOf(id, theirs)).toBe(false)
  })

  it('an interviewer gets 403 for a failed upload, with no flag', async () => {
    const interviewer = await seedUser(env.DB, companyId, 'interviewer')
    const theirs = await signTestToken(env.JWT_SECRET, { sub: interviewer, company_id: companyId, role: 'interviewer' })
    const res = await SELF.fetch(`https://test.local/api/candidates/${await failedUpload()}`, { headers: authHeader(theirs) })
    expect(res.status).toBe(403)
    expect(JSON.stringify(await res.json())).not.toContain('can_add_anyway')
  })

  it("another company gets 404 for the row, with no flag", async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const theirToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    const res = await SELF.fetch(`https://test.local/api/candidates/${await failedUpload()}`, { headers: authHeader(theirToken) })
    expect(res.status).toBe(404)
    expect(JSON.stringify(await res.json())).not.toContain('can_add_anyway')
  })
})

describe('POST /api/candidates/:id/add-anyway', () => {
  it('queues a refused upload again, with the document check skipped', async () => {
    const id = await failedUpload()
    const spy = queueSpy()
    const res = await addAnyway(id, spy.queue)
    expect(res.status).toBe(202)
    expect(await rowOf(id)).toEqual({ processing_status: 'queued', processing_error: null })
    expect(spy.sent).toEqual([{
      type: 'process-resume', candidateId: id, companyId, jobId,
      r2Key: `resumes/${companyId}/${jobId}/${id}.docx`, fileType: 'docx', skipDocumentCheck: true,
    }])
  })

  it.each(Object.entries(RESUME_REFUSALS))('accepts every refusal (%s)', async (_kind, sentence) => {
    expect((await addAnyway(await failedUpload({ reason: sentence }))).status).toBe(202)
  })

  it('refuses an upload that failed for another reason, and changes nothing', async () => {
    const reason = 'The file could not be read — it may be corrupt or password-protected'
    const id = await failedUpload({ reason })
    const spy = queueSpy()
    expect((await addAnyway(id, spy.queue)).status).toBe(409)
    expect(await rowOf(id)).toEqual({ processing_status: 'error', processing_error: reason })
    expect(spy.sent).toEqual([])
  })

  it('refuses a refused upload whose file was never stored', async () => {
    expect((await addAnyway(await failedUpload({ file: false }))).status).toBe(409)
  })

  it('refuses a candidate that is not a failed upload', async () => {
    const id = await insertCandidate(env.DB, companyId, jobId, 'Jane Doe')
    expect((await addAnyway(id)).status).toBe(409)
  })

  it('answers 404 for another company\'s upload and for an unknown id', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId))).id
    const theirs = await failedUpload({ company: other.companyId, job: otherJob })
    expect((await addAnyway(theirs)).status).toBe(404)
    expect((await rowOf(theirs))?.processing_status).toBe('error')
    expect((await addAnyway('no-such-id')).status).toBe(404)
  })

  it('answers 401 without a token', async () => {
    const id = await failedUpload()
    const res = await SELF.fetch(`https://test.local/api/candidates/${id}/add-anyway`, { method: 'POST' })
    expect(res.status).toBe(401)
  })

  it('queues once when the button is pressed twice at the same time', async () => {
    const id = await failedUpload()
    const spy = queueSpy()
    const statuses = (await Promise.all([addAnyway(id, spy.queue), addAnyway(id, spy.queue)])).map((r) => r.status).sort()
    expect(statuses).toEqual([202, 409])
    expect(spy.sent).toHaveLength(1)
  })

  it('puts the refusal back, so the button stays, when the queue cannot take the message', async () => {
    const id = await failedUpload()
    const res = await addAnyway(id, queueSpy(true).queue)
    expect(res.status).toBe(503)
    expect(await rowOf(id)).toEqual({ processing_status: 'error', processing_error: RESUME_REFUSALS.other })
  })

  it('still answers 503, not 500, when putting the refusal back fails too', async () => {
    const id = await failedUpload()
    // The real D1, except that the write that puts the refusal back fails.
    const DB = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'prepare') return (sql: string) => {
          if (/SET\s+processing_status = 'error'/.test(sql)) throw new Error('D1 unavailable (test)')
          return target.prepare(sql)
        }
        const value = Reflect.get(target, prop)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    expect((await addAnyway(id, queueSpy(true).queue, token, DB)).status).toBe(503)
  })
})

describe('GET /api/candidates — failed uploads say whether "Add anyway" applies', () => {
  it('is true only for a refused upload with its file', async () => {
    const refused = await failedUpload()
    const unreadable = await failedUpload({ reason: 'No readable text found in the resume' })
    const noFile = await failedUpload({ file: false })
    const res = await SELF.fetch(`https://test.local/api/candidates?job_id=${jobId}`, { headers: authHeader(token) })
    const items = ((await res.json()) as { data: { failed_uploads: { items: { id: string; can_add_anyway: boolean }[] } } }).data.failed_uploads.items
    const flag = (id: string) => items.find((f) => f.id === id)?.can_add_anyway
    expect([flag(refused), flag(unreadable), flag(noFile)]).toEqual([true, false, false])
  })
})

// SYN-161: the JD upload reads the text before it answers, so a Word file that
// unpacks to more than a Worker has would end the request itself.
describe('POST /api/jobs/parse-jd — a Word file that unpacks past the limit', () => {
  it('answers 422 with its own sentence, and stores, records and pays for nothing', async () => {
    const bomb = await oversizedDocx(DOCX_MAX_UNPACKED_BYTES + 1)
    expect(bomb.byteLength).toBeLessThan(100 * 1024)
    const stub = ai('job_description')
    const kvBefore = (await env.KV_CACHE.list()).keys.length
    const filesBefore = (await env.RESUME_BUCKET.list({ prefix: 'jd-pending/' })).objects.length
    const res = await parseJd(bomb, 'jd.docx', stub.ai)
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toBe(DOCX_TOO_LARGE_MESSAGE)
    expect(stub.calls).toMatchObject({ classify: 0, parse: 0 })
    expect((await env.KV_CACHE.list()).keys.length).toBe(kvBefore)
    expect((await env.RESUME_BUCKET.list({ prefix: 'jd-pending/' })).objects.length).toBe(filesBefore)
  })

  it('still answers "could not be read" for a file that is not a ZIP', async () => {
    const res = await parseJd(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), 'jd.docx')
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toMatch(/could not be read/)
  })
})
