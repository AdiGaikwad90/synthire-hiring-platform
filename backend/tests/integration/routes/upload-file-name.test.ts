import { describe, it, expect, beforeEach } from 'vitest'
import { env, createExecutionContext, createMessageBatch, getQueueResult, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { FILE_NAME_MAX } from '../../../src/utils/file-name'
import type { Env } from '../../../src/types/bindings'
import { stubAi, stubVectorize } from '../../setup/ai-stub'
import { seedCompanyAndRecruiter, makeJobData, insertCandidate, insertInterview, seedUser, signTestToken, authHeader, setNeuronsUsedToday } from '../../setup/factories'

/**
 * SYN-116 — a failed upload shows the name its file had.
 *
 * Failed uploads read "Upload failed · uploaded <time>": three of them could
 * not be told apart, and the name the file had was kept nowhere. The upload
 * now stores it (`candidates.file_name`, cleaned by `uploadedFileName()`), and
 * the failed-uploads list and the page of a failed upload give it.
 *
 * It stays in that row: it is not in the queue message, in no AI call and in
 * no vector, and it goes when the row is deleted.
 *
 * 401 and the other company's 404 of these routes are in candidate-upload and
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
  await setNeuronsUsedToday(env.DB, companyId, 0)
})

const DOCX = new Uint8Array([0x50, 0x4b, 0x03, 0x04]) // the mammoth stub reads any DOCX as a one-line resume

async function upload(name: string) {
  const sent: unknown[] = []
  const form = new FormData()
  form.append('jobId', jobId)
  form.append('file', new File([DOCX], name))
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request('https://test.local/api/candidates/upload', { method: 'POST', body: form, headers: authHeader(token) }),
    { ...env, RESUME_QUEUE: { send: async (m: unknown) => { sent.push(m) } } } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  expect(res.status).toBe(202)
  return { id: ((await res.json()) as { data: { candidateId: string } }).data.candidateId, sent }
}

async function get<T>(path: string, as = token) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`https://test.local${path}`, { headers: authHeader(as) }), env as unknown as Env, ctx)
  await waitOnExecutionContext(ctx)
  expect(res.status, path).toBe(200)
  return ((await res.json()) as { data: T }).data
}

const stored = async (id: string) =>
  (await env.DB.prepare('SELECT file_name FROM candidates WHERE id = ?').bind(id).first<{ file_name: string | null }>())?.file_name
const fail = (id: string) =>
  env.DB.prepare("UPDATE candidates SET processing_status = 'error', processing_error = 'No readable text found in the resume' WHERE id = ?").bind(id).run()

type List = { items: Record<string, unknown>[]; failed_uploads: { items: { id: string; file_name: string | null }[] } }

describe('the name of an uploaded file — happy path', () => {
  it('is stored with the upload, and given with the failed upload and on its page', async () => {
    const { id } = await upload('Asha Rao - CV (final).docx')
    expect(await stored(id)).toBe('Asha Rao - CV (final).docx')
    // It is not the candidate's name: that stays the placeholder until the resume is read.
    expect(await env.DB.prepare('SELECT name FROM candidates WHERE id = ?').bind(id).first('name')).toBe('Processing...')

    await fail(id)
    const list = await get<List>(`/api/candidates?job_id=${jobId}`)
    expect(list.failed_uploads.items).toHaveLength(1)
    expect(list.failed_uploads.items[0]).toMatchObject({ id, file_name: 'Asha Rao - CV (final).docx' })
    expect((await get<{ file_name: string | null }>(`/api/candidates/${id}`)).file_name).toBe('Asha Rao - CV (final).docx')
  })
})

describe('the name of an uploaded file — positive variants', () => {
  it('keeps letters of other scripts and an emoji as they were sent', async () => {
    const { id } = await upload('履歴書 José 📄.docx')
    expect(await stored(id)).toBe('履歴書 José 📄.docx')
  })

  it('tells three failed uploads apart', async () => {
    for (const name of ['one.docx', 'two.docx', 'three.docx']) await fail((await upload(name)).id)
    const list = await get<List>(`/api/candidates?job_id=${jobId}`)
    expect(list.failed_uploads.items.map((f) => f.file_name).sort()).toEqual(['one.docx', 'three.docx', 'two.docx'])
  })

  // A decision, pinned: the name is for failed uploads. A row of the candidate list does not carry it.
  it('is not in the rows of the candidate list', async () => {
    const { id } = await upload('listed.docx')
    await env.DB.prepare("UPDATE candidates SET processing_status = 'complete', name = 'Asha Rao' WHERE id = ?").bind(id).run()
    const list = await get<List>(`/api/candidates?job_id=${jobId}`)
    expect(list.items).toHaveLength(1)
    expect(list.items[0]).not.toHaveProperty('file_name')
    expect(JSON.stringify(list)).not.toContain('listed.docx')
  })
})

describe('the name of an uploaded file — boundaries', () => {
  it('keeps a name of exactly the limit, and cuts a longer one to it', async () => {
    const at = `${'a'.repeat(FILE_NAME_MAX - 5)}.docx`
    expect(await stored((await upload(at)).id)).toBe(at)
    expect(await stored((await upload(`x${at}`)).id)).toBe(`x${at}`.slice(0, FILE_NAME_MAX))
  })
})

describe('the name of an uploaded file — hostile and empty input', () => {
  it.each([
    ['a path', '../../secret/cv.docx', 'cv.docx'],
    ['a Windows path', 'C:\\fakepath\\cv.docx', 'cv.docx'],
    ['a direction override', 'cv\u202Excod.exe', 'cvxcod.exe'],
    ['a control character', 'c\u0007v.docx', 'cv.docx'],
    // Not in a list of ranges: the rule asks Unicode what is not drawn, and workerd must know the answer too.
    ['a letter mark that is not drawn', `cv${String.fromCodePoint(0x061c)}xcod.exe`, 'cvxcod.exe'],
    ['a tag character and a filler', `c${String.fromCodePoint(0xe0063)}v${String.fromCodePoint(0x3164)}.docx`, 'cv.docx'],
    ['markup', '<b>cv</b>.docx', 'b>.docx'],
  ])('stores %s cleaned', async (_what, sent, kept) => {
    expect(await stored((await upload(sent)).id)).toBe(kept)
  })

  it('stores no name when nothing is left of it, and the upload goes on', async () => {
    const { id, sent } = await upload('\u202e')
    expect(await stored(id)).toBeNull()
    expect(sent).toHaveLength(1)
  })

  // The name is of the upload, not of the stored file: a failure before the file was stored keeps it.
  it('gives the name of a failed upload whose file was not stored', async () => {
    const { id } = await upload('never-stored.docx')
    await env.DB.prepare("UPDATE candidates SET processing_status = 'error', processing_error = 'Could not store the uploaded file', resume_url = NULL WHERE id = ?").bind(id).run()
    const list = await get<List & { failed_uploads: { items: { has_file: boolean }[] } }>(`/api/candidates?job_id=${jobId}`)
    expect(list.failed_uploads.items[0]).toMatchObject({ id, file_name: 'never-stored.docx', has_file: false })
  })

  // Rows from before the column, and rows a test or a script inserts.
  it('gives null for an upload that has no name stored', async () => {
    const id = await insertCandidate(env.DB, companyId, jobId, 'Processing...')
    await fail(id)
    const list = await get<List>(`/api/candidates?job_id=${jobId}`)
    expect(list.failed_uploads.items[0]).toMatchObject({ id, file_name: null })
    expect((await get<{ file_name: string | null }>(`/api/candidates/${id}`)).file_name).toBeNull()
  })
})

describe('the name of an uploaded file — where it does not go', () => {
  const NAME = 'zq-unique-file-name-7731.docx'

  it('is not in the queue message, in no AI call and in no vector, and stays stored after processing', async () => {
    const { id, sent } = await upload(NAME)
    expect(JSON.stringify(sent)).not.toContain('zq-unique')

    const stub = stubAi()
    const aiInputs: string[] = []
    const vectors: string[] = []
    const e = {
      ...env,
      AI: { run: async (model: string, input: unknown) => { aiInputs.push(JSON.stringify(input)); return (stub.ai as unknown as { run: (m: string, i: unknown) => Promise<unknown> }).run(model, input) } },
      VECTORIZE: { ...stubVectorize().index, upsert: async (v: unknown) => { vectors.push(JSON.stringify(v)); return {} } },
    } as unknown as Env
    const batch = createMessageBatch('synthire-resume-jobs-test', [{ id: 'm1', timestamp: new Date(), attempts: 1, body: sent[0] }])
    const ctx = createExecutionContext()
    await worker.queue(batch, e, ctx)
    await getQueueResult(batch, ctx)

    const row = await env.DB.prepare('SELECT processing_status, file_name FROM candidates WHERE id = ?').bind(id).first<{ processing_status: string; file_name: string }>()
    expect(row).toEqual({ processing_status: 'complete', file_name: NAME })
    expect(aiInputs.length).toBeGreaterThan(0)
    expect(aiInputs.join('\n')).not.toContain('zq-unique')
    expect(vectors.length).toBeGreaterThan(0)
    expect(vectors.join('\n')).not.toContain('zq-unique')
  })

  // Text from a request does not become the name of a file on someone's disk.
  it('is not the name the API gives the download', async () => {
    const { id } = await upload(NAME.replace('7731', '5518'))
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request(`https://test.local/api/candidates/${id}/resume`, { headers: authHeader(token) }), env as unknown as Env, ctx)
    await waitOnExecutionContext(ctx)
    expect(res.status).toBe(200)
    await res.arrayBuffer()
    const header = res.headers.get('content-disposition') ?? ''
    expect(header).toContain('Processing____Resume.docx')
    expect(header).not.toContain('zq-unique')
  })

  it('goes with the row when the upload is removed, and is in no audit row', async () => {
    const GONE = 'zq-unique-removed-4420.docx' // not NAME: the row of the test above is still there
    const { id } = await upload(GONE)
    expect(await stored(id)).toBe(GONE)
    await fail(id)
    const ctx = createExecutionContext()
    const res = await worker.fetch(
      new Request(`https://test.local/api/candidates/${id}`, { method: 'DELETE', headers: authHeader(token) }),
      { ...env, VECTORIZE: stubVectorize().index } as unknown as Env, ctx,
    )
    await waitOnExecutionContext(ctx)
    expect(res.status).toBe(200)

    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM candidates WHERE id = ? OR file_name = ?').bind(id, GONE).first<{ n: number }>())!.n).toBe(0)
    const audit = await env.DB.prepare('SELECT * FROM audit_log WHERE company_id = ?').bind(companyId).all()
    expect(audit.results.length).toBeGreaterThan(0)
    expect(JSON.stringify(audit.results)).not.toContain('zq-unique')
  })
})

describe('the name of an uploaded file — who is given it', () => {
  // An interviewer sees the candidate of an interview that is theirs. The name
  // of the file is the recruiter's own text, and no screen of theirs shows it.
  it('gives it to a recruiter and an admin, and not to the interviewer of the candidate', async () => {
    const { id } = await upload('notes - second choice.docx')
    await env.DB.prepare("UPDATE candidates SET processing_status = 'complete', name = 'Asha Rao' WHERE id = ?").bind(id).run()
    const interviewer = await seedUser(env.DB, companyId, 'interviewer')
    await insertInterview(env.DB, { companyId, jobId, candidateId: id, interviewerId: interviewer })
    const admin = await seedUser(env.DB, companyId, 'admin')
    const as = (sub: string, role: 'admin' | 'interviewer') => signTestToken(env.JWT_SECRET, { sub, company_id: companyId, role })

    expect((await get<{ file_name: string | null }>(`/api/candidates/${id}`)).file_name).toBe('notes - second choice.docx')
    expect((await get<{ file_name: string | null }>(`/api/candidates/${id}`, await as(admin, 'admin'))).file_name).toBe('notes - second choice.docx')
    const theirs = await get<{ name: string; file_name: string | null }>(`/api/candidates/${id}`, await as(interviewer, 'interviewer'))
    expect(theirs.name).toBe('Asha Rao')
    expect(theirs.file_name).toBeNull()
  })
})
