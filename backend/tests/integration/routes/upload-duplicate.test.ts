import { describe, it, expect, beforeEach } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { createCandidate, DUPLICATE_FILE_MESSAGE } from '../../../src/db/queries/candidates'
import { RESUME_REFUSALS } from '../../../src/services/ai/prompts/document-kind'
import { sha256Hex } from '../../../src/utils/hash'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, makeJobData, insertCandidate, signTestToken, authHeader } from '../../setup/factories'

/**
 * SYN-117 — the same file is not added to a job twice.
 *
 * A resume dropped a second time became a second candidate: parsed and scored
 * again, and shown twice. The upload now stores a hash of the file's bytes
 * (`candidates.file_hash`) and refuses, with 409, a file that the job already
 * has as a row that is not a failed upload. The row is made only when no such
 * row is there, in one statement, so two uploads at the same moment cannot
 * both pass. "Add anyway" on a refused upload has the same rule.
 *
 * Not caught, on purpose: the same person with a different file, the same file
 * on another job, and a row from before the column (it has no hash).
 *
 * 401 and the other roles of these routes are in candidate-upload and
 * role-scoping tests; no route is new here.
 */

let companyId: string
let recruiterId: string
let jobId: string
let token: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  ;({ companyId, recruiterId } = s)
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { required_skills: ['Go'] }))).id
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
})

/** A DOCX by its first bytes. `n` makes two files differ by one byte. */
const docx = (n = 0) => new Uint8Array([0x50, 0x4b, 0x03, 0x04, n])

type Answer = { success: boolean; error?: string; data?: { candidateId: string } }

async function call(path: string, init: RequestInit, as: string, over: Partial<Env> = {}) {
  const sent: unknown[] = []
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, { ...init, headers: { ...authHeader(as), ...(init.headers as Record<string, string> | undefined) } }),
    { ...env, ...over, RESUME_QUEUE: { send: async (m: unknown) => { sent.push(m) } } } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) as Answer, sent }
}

async function upload(bytes: Uint8Array, o: { name?: string; job?: string; as?: string; fields?: Record<string, string>; over?: Partial<Env> } = {}) {
  const form = new FormData()
  form.append('jobId', o.job ?? jobId)
  form.append('file', new File([bytes], o.name ?? 'cv.docx'))
  for (const [k, v] of Object.entries(o.fields ?? {})) form.append(k, v)
  const r = await call('/api/candidates/upload', { method: 'POST', body: form }, o.as ?? token, o.over)
  return { ...r, id: r.body.data?.candidateId as string }
}

const addAnyway = (id: string) => call(`/api/candidates/${id}/add-anyway`, { method: 'POST' }, token)

const rows = async (job = jobId) =>
  (await env.DB.prepare('SELECT id, processing_status, processing_error, file_hash FROM candidates WHERE job_id = ?').bind(job)
    .all<{ id: string; processing_status: string; processing_error: string | null; file_hash: string | null }>()).results
const files = async (company = companyId) => (await env.RESUME_BUCKET.list({ prefix: `resumes/${company}/` })).objects.length
const audits = async () =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE company_id = ? AND action = 'candidate_added'").bind(companyId).first<{ n: number }>())!.n
const setStatus = (id: string, status: string, error: string | null = null) =>
  env.DB.prepare('UPDATE candidates SET processing_status = ?, processing_error = ? WHERE id = ?').bind(status, error, id).run()
const setStage = (id: string, stage: string) =>
  env.DB.prepare("UPDATE candidates SET processing_status = 'complete', status = ? WHERE id = ?").bind(stage, id).run()
const REFUSED = RESUME_REFUSALS.other

describe('a file that the job already has — happy path', () => {
  it('is refused with 409 and the reason, and nothing is added: no row, no file, no message, no audit row', async () => {
    const first = await upload(docx())
    expect(first.status).toBe(202)
    expect(first.sent).toHaveLength(1)

    const second = await upload(docx())
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ success: false, error: DUPLICATE_FILE_MESSAGE })
    expect(DUPLICATE_FILE_MESSAGE).toBe('This file is already on this job, so no candidate was added.')
    expect(second.sent).toEqual([])
    expect((await rows()).map((r) => r.id)).toEqual([first.id])
    expect(await files()).toBe(1)
    expect(await audits()).toBe(1)
  })
})

describe('a file that the job already has — positive variants', () => {
  it('is refused under another name too: the bytes are compared, not the name', async () => {
    expect((await upload(docx(), { name: 'Asha Rao.docx' })).status).toBe(202)
    expect((await upload(docx(), { name: 'Asha Rao (1).docx' })).status).toBe(409)
    expect(await rows()).toHaveLength(1)
  })

  // Production has the daily upload limit on, and there the row is made by another form of the
  // INSERT (two conditions). The tests and local development have the limit off.
  it('is refused where the daily upload limit is on and not reached, as in production', async () => {
    const LIMITED = { RATE_LIMIT_ENABLED: 'true', UPLOADS_COMPANY_DAILY_LIMIT: '50' } as Partial<Env>
    expect((await upload(docx(0), { over: LIMITED })).status).toBe(202)
    const same = await upload(docx(0), { over: LIMITED })
    expect(same.status).toBe(409)
    expect(same.body.error).toBe(DUPLICATE_FILE_MESSAGE)
    expect((await upload(docx(1), { over: LIMITED })).status).toBe(202)
    expect(await rows()).toHaveLength(2)
  })

  it('is taken on another job of the company', async () => {
    const other = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Another job' }))).id
    expect((await upload(docx())).status).toBe(202)
    expect((await upload(docx(), { job: other })).status).toBe(202)
    expect(await rows()).toHaveLength(1)
    expect(await rows(other)).toHaveLength(1)
  })

  it('is taken when it differs by one byte', async () => {
    expect((await upload(docx(0))).status).toBe(202)
    expect((await upload(docx(1))).status).toBe(202)
    expect(await rows()).toHaveLength(2)
  })

  it('is taken again when the earlier upload failed', async () => {
    const first = await upload(docx())
    await setStatus(first.id, 'error', 'No readable text found in the resume')
    const again = await upload(docx())
    expect(again.status).toBe(202)
    expect((await rows()).map((r) => r.processing_status).sort()).toEqual(['error', 'queued'])
  })

  it('is taken again when the earlier candidate was deleted', async () => {
    const first = await upload(docx())
    await setStatus(first.id, 'complete')
    expect((await call(`/api/candidates/${first.id}`, { method: 'DELETE' }, token)).status).toBe(200)
    const again = await upload(docx())
    expect(again.status).toBe(202)
    expect((await rows()).map((r) => r.id)).toEqual([again.id])
  })

  // Hostile: one company must not learn from a 409 that another company has a file.
  it("is taken by another company on its own job, and that company's job is not counted", async () => {
    expect((await upload(docx())).status).toBe(202)
    const b = await seedCompanyAndRecruiter(env.DB)
    const bJob = (await createJob(env.DB, makeJobData(b.companyId, b.recruiterId))).id
    const bToken = await signTestToken(env.JWT_SECRET, { sub: b.recruiterId, company_id: b.companyId, role: 'recruiter' })
    const theirs = await upload(docx(), { job: bJob, as: bToken })
    expect(theirs.status).toBe(202)
    expect(await files(b.companyId)).toBe(1)
  })
})

describe('a file that the job already has — boundaries', () => {
  it.each(['queued', 'pending', 'parsing', 'scoring', 'complete'])('is refused while the earlier upload is "%s"', async (status) => {
    const first = await upload(docx())
    await setStatus(first.id, status)
    const second = await upload(docx())
    expect(second.status, status).toBe(409)
    expect(await rows()).toHaveLength(1)
  })

  // The rule reads only whether the earlier upload failed. A candidate who was
  // rejected or hired is still a candidate of the job, so the file is a copy.
  it.each(['rejected', 'hired', 'shortlisted'])('is refused when the earlier candidate is "%s"', async (stage) => {
    const first = await upload(docx())
    await setStage(first.id, stage)
    const second = await upload(docx())
    expect(second.status, stage).toBe(409)
    expect(second.body.error).toBe(DUPLICATE_FILE_MESSAGE)
    expect(await rows()).toHaveLength(1)
  })

  it('is refused when the two uploads say where the candidate came from: a source does not turn the rule off', async () => {
    const first = await upload(docx(), { fields: { source: 'referral' } })
    expect(first.status).toBe(202)
    expect((await rows())[0].file_hash).toBe(await sha256Hex(docx()))
    expect((await upload(docx(), { fields: { source: 'referral' } })).status).toBe(409)
    expect((await upload(docx())).status).toBe(409)
    expect(await rows()).toHaveLength(1)
  })

  // A PDF or a DOCX is not text. Bytes that are not UTF-8 all become the same
  // replacement character when a file is read as text, so a hash of the text
  // would call two different files one file.
  it('takes two files that differ only in bytes that are not UTF-8 text', async () => {
    const binary = (...tail: number[]) => new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...tail])
    expect((await upload(binary(0xff, 0x80))).status).toBe(202)
    expect((await upload(binary(0xfe, 0x81))).status).toBe(202)
    expect(await rows()).toHaveLength(2)
  })

  // The rule has no age: a copy of a file that was added a year ago is a copy.
  it('is refused when the earlier upload is a year old', async () => {
    const first = await upload(docx())
    await env.DB.prepare("UPDATE candidates SET processing_status = 'complete', created_at = ?, updated_at = ? WHERE id = ?")
      .bind('2025-12-01T09:00:00.000Z', '2025-12-01T09:05:00.000Z', first.id).run()
    expect((await upload(docx())).status).toBe(409)
    expect(await rows()).toHaveLength(1)
  })

  // A resume with pictures is megabytes. All of its bytes are in the hash:
  // two files of the largest size that the upload takes, which differ only in
  // the last byte, are two files.
  it('compares every byte of a file of the largest size that the upload takes', async () => {
    const big = (last: number) => {
      const b = new Uint8Array(Number(env.MAX_UPLOAD_BYTES ?? 10_485_760))
      b.set([0x50, 0x4b, 0x03, 0x04])
      b[b.length - 1] = last
      return b
    }
    expect((await upload(big(1))).status).toBe(202)
    expect((await upload(big(2))).status).toBe(202)
    expect((await upload(big(1))).status).toBe(409)
    expect(await rows()).toHaveLength(2)
  })

  // The upload dialog sends a dropped batch all at once. A check that reads
  // first and writes afterwards lets both copies of a file through.
  it('concurrency: of two uploads of one file at the same moment, one is taken and one is refused', async () => {
    const both = await Promise.all([upload(docx()), upload(docx())])
    expect(both.map((r) => r.status).sort()).toEqual([202, 409])
    expect(await rows()).toHaveLength(1)
    expect(await files()).toBe(1)
    expect(both.flatMap((r) => r.sent)).toHaveLength(1)
  })

  it('the daily limit and a duplicate together: the answer names the duplicate, and another file still gets 429', async () => {
    const LIMITED = { RATE_LIMIT_ENABLED: 'true', UPLOADS_COMPANY_DAILY_LIMIT: '1' } as Partial<Env>
    expect((await upload(docx(0), { over: LIMITED })).status).toBe(202)
    const same = await upload(docx(0), { over: LIMITED })
    expect(same.status).toBe(409)
    expect(same.body.error).toBe(DUPLICATE_FILE_MESSAGE)
    const other = await upload(docx(1), { over: LIMITED })
    expect(other.status).toBe(429)
    expect(other.body.error).toMatch(/1 resumes today/)
    expect(await rows()).toHaveLength(1)
  })
})

describe('a file that the job already has — the daily limit and a failed copy', () => {
  // The reason for a refusal is read with the same rule as the refusal. A
  // failed copy is not a copy, so at the limit the answer is the limit's.
  it('at the daily limit, a file whose earlier upload failed gets the answer of the limit, not the duplicate one', async () => {
    const LIMITED = { RATE_LIMIT_ENABLED: 'true', UPLOADS_COMPANY_DAILY_LIMIT: '2' } as Partial<Env>
    const failed = await upload(docx(1), { over: LIMITED })
    expect(failed.status).toBe(202)
    await setStatus(failed.id, 'error', 'No readable text found in the resume')
    expect((await upload(docx(2), { over: LIMITED })).status).toBe(202)

    const again = await upload(docx(1), { over: LIMITED })
    expect(again.status).toBe(429)
    expect(again.body.error).toMatch(/2 resumes today/)
    expect(await rows()).toHaveLength(2)
  })
})

describe('a file that the job already has — invalid and hostile input', () => {
  it('a file_hash sent with the form is not used: the stored hash is the hash of the bytes', async () => {
    const fake = 'f'.repeat(64)
    const first = await upload(docx(0), { fields: { file_hash: fake } })
    expect(first.status).toBe(202)
    const real = await sha256Hex(docx(0))
    expect((await rows())[0].file_hash).toBe(real)

    // Another file that claims the first file's hash is taken: the field cannot make the app refuse a file.
    expect((await upload(docx(1), { fields: { file_hash: real } })).status).toBe(202)
    // The same file with another claimed hash is refused: the field cannot get a copy in.
    expect((await upload(docx(0), { fields: { file_hash: fake } })).status).toBe(409)
    expect(await rows()).toHaveLength(2)
  })

  it('the hash is in no answer of the API', async () => {
    const live = await upload(docx(0))
    const failed = await upload(docx(1))
    await setStatus(live.id, 'complete')
    await setStatus(failed.id, 'error', REFUSED)
    const hashes = [await sha256Hex(docx(0)), await sha256Hex(docx(1))]
    expect((await rows()).map((r) => r.file_hash).sort()).toEqual([...hashes].sort())

    const answers = [
      await call(`/api/candidates?job_id=${jobId}`, {}, token),
      await call(`/api/candidates/${live.id}`, {}, token),
      await call(`/api/candidates/${failed.id}`, {}, token),
      await call(`/api/candidates/processing?ids=${live.id},${failed.id}`, {}, token),
      await call(`/api/candidates/${live.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'shortlisted' }), headers: { 'Content-Type': 'application/json' } }, token),
    ]
    for (const [i, a] of answers.entries()) {
      expect(a.status, `answer ${i}`).toBe(200)
      expect(a.text, `answer ${i}`).not.toContain('file_hash')
      for (const h of hashes) expect(a.text, `answer ${i}`).not.toContain(h)
    }
  })
})

describe('a file that the job already has — empty and legacy', () => {
  // A limit, not a wish: a row from before the column has no hash, so the app cannot know that it is the same file.
  it('a row from before the column is not compared, so the file is taken', async () => {
    await insertCandidate(env.DB, companyId, jobId, 'From before the column')
    expect((await rows())[0].file_hash).toBeNull()
    expect((await upload(docx())).status).toBe(202)
    expect(await rows()).toHaveLength(2)
  })
})

describe('"Add anyway" on a refused upload — the same rule', () => {
  it('happy path: a refused file that no other row of the job has is sent on', async () => {
    const refused = await upload(docx())
    await setStatus(refused.id, 'error', REFUSED)
    const res = await addAnyway(refused.id)
    expect(res.status).toBe(202)
    expect(res.sent).toHaveLength(1)
    expect((await rows())[0].processing_status).toBe('queued')
  })

  it('is refused with the reason when the job has the same file now, and the refused upload stays as it was', async () => {
    const refused = await upload(docx())
    await setStatus(refused.id, 'error', REFUSED)
    const live = await upload(docx()) // allowed: the earlier one failed
    expect(live.status).toBe(202)

    const res = await addAnyway(refused.id)
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false, error: DUPLICATE_FILE_MESSAGE })
    expect(res.sent).toEqual([])
    const row = (await rows()).find((r) => r.id === refused.id)!
    expect(row).toMatchObject({ processing_status: 'error', processing_error: REFUSED })
  })

  // The usual case: the recruiter added the file again, it was processed, and
  // then they press "Add anyway" on the refused copy.
  it.each(['queued', 'pending', 'parsing', 'scoring', 'complete'])('is refused while the other row of the file is "%s"', async (status) => {
    const refused = await upload(docx())
    await setStatus(refused.id, 'error', REFUSED)
    const live = await upload(docx())
    await setStatus(live.id, status)

    const res = await addAnyway(refused.id)
    expect(res.status, status).toBe(409)
    expect(res.body.error).toBe(DUPLICATE_FILE_MESSAGE)
    expect(res.sent).toEqual([])
  })

  it.each(['rejected', 'hired'])('is refused when the other row of the file is a %s candidate', async (stage) => {
    const refused = await upload(docx())
    await setStatus(refused.id, 'error', REFUSED)
    const live = await upload(docx())
    await setStage(live.id, stage)
    const res = await addAnyway(refused.id)
    expect(res.status, stage).toBe(409)
    expect(res.body.error).toBe(DUPLICATE_FILE_MESSAGE)
  })

  it('compares the bytes, not the name: a copy under another name is refused, and another file under the same name is sent on', async () => {
    const copy = await upload(docx(0), { name: 'first.docx' })
    await setStatus(copy.id, 'error', REFUSED)
    expect((await upload(docx(0), { name: 'second.docx' })).status).toBe(202)
    const refusedCopy = await addAnyway(copy.id)
    expect(refusedCopy.status).toBe(409)
    expect(refusedCopy.body.error).toBe(DUPLICATE_FILE_MESSAGE)

    const other = await upload(docx(1), { name: 'second.docx' })
    await setStatus(other.id, 'error', REFUSED)
    expect((await addAnyway(other.id)).status).toBe(202)
  })

  // The row that was just sent on is no refused upload. It is not a copy of
  // itself: a second press gets the old answer.
  it('a second press on a row that was just sent on gets the old answer, not the duplicate one', async () => {
    const refused = await upload(docx())
    await setStatus(refused.id, 'error', REFUSED)
    expect((await addAnyway(refused.id)).status).toBe(202)
    const second = await addAnyway(refused.id)
    expect(second.status).toBe(409)
    expect(second.body.error).toBe('Only a file the document check refused can be added anyway')
    expect(second.sent).toEqual([])
  })

  it('is sent on when only another job of the company has the same file', async () => {
    const other = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Another job' }))).id
    expect((await upload(docx(), { job: other })).status).toBe(202)
    const refused = await upload(docx())
    await setStatus(refused.id, 'error', REFUSED)
    expect((await addAnyway(refused.id)).status).toBe(202)
  })

  it('of two refused copies of one file, the first is sent on and the second is refused', async () => {
    const a = await upload(docx())
    await setStatus(a.id, 'error', REFUSED)
    const b = await upload(docx())
    await setStatus(b.id, 'error', REFUSED)

    expect((await addAnyway(a.id)).status).toBe(202)
    const second = await addAnyway(b.id)
    expect(second.status).toBe(409)
    expect(second.body.error).toBe(DUPLICATE_FILE_MESSAGE)
    expect((await rows()).map((r) => r.processing_status).sort()).toEqual(['error', 'queued'])
  })

  it('concurrency: "Add anyway" on two refused copies at the same moment sends one on', async () => {
    const a = await upload(docx())
    await setStatus(a.id, 'error', REFUSED)
    const b = await upload(docx())
    await setStatus(b.id, 'error', REFUSED)
    const both = await Promise.all([addAnyway(a.id), addAnyway(b.id)])
    expect(both.map((r) => r.status).sort()).toEqual([202, 409])
    expect((await rows()).map((r) => r.processing_status).sort()).toEqual(['error', 'queued'])
  })

  it('legacy: a refused upload with no hash is sent on, as before', async () => {
    const refused = await upload(docx())
    await env.DB.prepare("UPDATE candidates SET file_hash = NULL, processing_status = 'error', processing_error = ? WHERE id = ?").bind(REFUSED, refused.id).run()
    await insertCandidate(env.DB, companyId, jobId, 'Another row with no hash')
    expect((await addAnyway(refused.id)).status).toBe(202)
  })

  it('a file that is not a refused upload still gets the old answer, not the duplicate one', async () => {
    const failed = await upload(docx())
    await setStatus(failed.id, 'error', 'No readable text found in the resume')
    const res = await addAnyway(failed.id)
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('Only a file the document check refused can be added anyway')
  })
})

describe('createCandidate — error contract', () => {
  const data = (hash: string | null) => ({ job_id: jobId, company_id: companyId, name: 'Processing...', processing_status: 'queued', file_hash: hash })

  it('throws AppError 409 for a file that the job has, and makes no row', async () => {
    const hash = await sha256Hex(docx())
    expect(await createCandidate(env.DB, data(hash))).toMatchObject({ job_id: jobId })
    await expect(createCandidate(env.DB, data(hash))).rejects.toMatchObject({ name: 'AppError', statusCode: 409, message: DUPLICATE_FILE_MESSAGE })
    expect(await rows()).toHaveLength(1)
  })

  it('still returns null at the daily limit, and makes rows with no hash without a comparison', async () => {
    expect(await createCandidate(env.DB, data(null))).not.toBeNull()
    expect(await createCandidate(env.DB, data(null))).not.toBeNull()
    expect(await createCandidate(env.DB, data(await sha256Hex(docx())), { maxToday: 2 })).toBeNull()
    expect(await rows()).toHaveLength(2)
  })

  it('takes an empty hash as no hash: two such rows are made, and each has NULL', async () => {
    expect(await createCandidate(env.DB, data(''))).not.toBeNull()
    expect(await createCandidate(env.DB, data(''))).not.toBeNull()
    expect((await rows()).map((r) => r.file_hash)).toEqual([null, null])
  })

  it('does not give the hash back with the row it made', async () => {
    const made = await createCandidate(env.DB, data(await sha256Hex(docx())))
    expect(made).not.toHaveProperty('file_hash')
  })
})
