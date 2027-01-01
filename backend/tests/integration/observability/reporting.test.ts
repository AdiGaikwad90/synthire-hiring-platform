import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext, createMessageBatch, getQueueResult, createScheduledController } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import type { Env } from '../../../src/types/bindings'
import { QUEUE_MAX_RETRIES } from '../../../src/queue/failures'
import { resetSendBudget } from '../../../src/services/observability/report'
import { stubAi, stubVectorize } from '../../setup/ai-stub'
import { seedCompanyAndRecruiter, makeJobData, insertCandidate, signTestToken, authHeader, setNeuronsUsedToday } from '../../setup/factories'
import { DOCX_BYTES } from '../../fixtures/docx'

/**
 * SYN-047. Unhandled errors from the three entry points — a request, the queue
 * consumer, the cron — must reach the error tracker with enough to find them:
 * where, what, and for a request the id the caller was given.
 */
const DSN = 'https://publickey@o1.ingest.sentry.io/77'
const SENTRY = 'https://o1.ingest.sentry.io/api/77/envelope/'

let token: string
let companyId: string
let recruiterId: string
let jobId: string
let candidateId: string
let fetchSpy: ReturnType<typeof vi.spyOn>
let errorSpy: ReturnType<typeof vi.spyOn>
let logSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId)
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
  resetSendBudget()
  // Sentry is never reached from a test.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"id":"stub"}', { status: 200 }))
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

/** The events posted to Sentry so far. */
const events = () => (fetchSpy.mock.calls as unknown as [string, RequestInit][])
  .filter(([url]) => url === SENTRY)
  .map(([, init]) => JSON.parse(String(init.body).split('\n')[2]) as { tags: Record<string, string>; exception: { values: { type: string; value: string }[] }; request?: { method: string; url: string }; user?: { id: string }; extra: Record<string, unknown>; environment: string })
/** The structured error lines written so far. */
const errorLines = () => errorSpy.mock.calls.flatMap((c: unknown[]) => { try { const j = JSON.parse(String(c[0])); return j.level === 'error' ? [j] : [] } catch { return [] } })

/** A database that fails on its first use — what a route cannot have planned for. */
const brokenDb = { prepare() { throw new Error('db exploded with secret detail') }, batch() { throw new Error('db exploded with secret detail') } }

async function request(path: string, over: Partial<Env> = {}, init: RequestInit = {}) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`https://test.local${path}`, { ...init, headers: { ...authHeader(token), ...(init.headers as Record<string, string> | undefined) } }), { ...env, SENTRY_DSN: DSN, ...over } as unknown as Env, ctx)
  await waitOnExecutionContext(ctx)
  return { status: res.status, body: (await res.json()) as { success: boolean; error: string; request_id: string } }
}

describe('a request that fails unexpectedly (SYN-047)', () => {
  it('happy path: answers 500 without the detail, and reports the error with the id the caller was given', async () => {
    const res = await request('/api/jobs', { DB: brokenDb as unknown as Env['DB'] })
    expect(res.status).toBe(500)
    expect(res.body.error).toBe('Internal server error')
    expect(JSON.stringify(res.body)).not.toContain('db exploded')
    expect(res.body.request_id).toBeTruthy()

    const sent = events()
    expect(sent).toHaveLength(1)
    expect(sent[0].tags).toMatchObject({ where: 'fetch', request_id: res.body.request_id, company_id: companyId })
    expect(sent[0].exception.values[0]).toMatchObject({ type: 'Error', value: 'db exploded with secret detail' })
    expect(sent[0].request).toEqual({ method: 'GET', url: '/api/jobs' })
    expect(sent[0].user).toEqual({ id: recruiterId })

    const lines = errorLines()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ where: 'fetch', requestId: res.body.request_id, path: '/api/jobs', message: 'db exploded with secret detail' })
  })

  it('the id in the error body is the id of the request\'s own log line', async () => {
    const res = await request('/api/jobs', { DB: brokenDb as unknown as Env['DB'] })
    const requestLines = logSpy.mock.calls.flatMap((c: unknown[]) => { try { const j = JSON.parse(String(c[0])); return j.path === '/api/jobs' ? [j] : [] } catch { return [] } })
    expect(requestLines).toHaveLength(1)
    expect(requestLines[0]).toMatchObject({ requestId: res.body.request_id, status: 500 })
  })

  it('positive variants: with no SENTRY_DSN the answer and the line are the same, and nothing is sent', async () => {
    const res = await request('/api/jobs', { DB: brokenDb as unknown as Env['DB'], SENTRY_DSN: undefined })
    expect(res.status).toBe(500)
    expect(errorLines()).toHaveLength(1)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('does not report the answers the API gives on purpose: 404, 422, and a 503 from the AI budget', async () => {
    expect((await request('/api/jobs/no-such-job')).status).toBe(404)
    expect((await request('/api/candidates?status=not-a-stage')).status).toBe(422)
    // A ZodError thrown inside a handler (not by the route's validator) goes through the error handler.
    expect((await request(`/api/candidates/${candidateId}/questions`, {}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ regenerate: 'yes please' }) })).status).toBe(422)

    await setNeuronsUsedToday(env.DB, companyId, Number(env.NEURONS_DAILY_LIMIT))
    try {
      const refused = await request(`/api/candidates/${candidateId}/questions`, {}, { method: 'POST' })
      expect(refused.status).toBe(503)
    } finally {
      await setNeuronsUsedToday(env.DB, companyId, 0)
    }

    expect(events()).toEqual([])
    expect(errorLines()).toEqual([])
  })

  // Anyone can send a body that is not JSON, without logging in. It used to be
  // answered 500 "Internal server error" — and would have been reported each time.
  it('hostile: a body that is not JSON is the caller\'s mistake — 400, and nothing is reported', async () => {
    const res = await request('/api/auth/login', {}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' })
    expect(res.status).toBe(400)
    expect(res.body.success).toBe(false)
    expect(res.body.error).toMatch(/json/i)
    expect(res.body.request_id).toBeTruthy()
    expect(events()).toEqual([])
    expect(errorLines()).toEqual([])
  })

  // What a removed model looks like (SYN-073): every model answers, none usably.
  it('reports "no AI model gave a usable answer" from a request, although the caller gets a 503', async () => {
    const AI = { run: async () => ({ response: 'not json at all' }) }
    const res = await request(`/api/candidates/${candidateId}/questions`, { AI: AI as unknown as Env['AI'] }, { method: 'POST' })
    expect(res.status).toBe(503)
    const sent = events()
    expect(sent).toHaveLength(1)
    expect(sent[0].exception.values[0].value).toMatch(/exhausted/i)
    expect(sent[0].tags.request_id).toBe(res.body.request_id)
  })

  it('error contract: Sentry being down changes nothing for the caller', async () => {
    fetchSpy.mockRejectedValue(new Error('sentry unreachable'))
    const res = await request('/api/jobs', { DB: brokenDb as unknown as Env['DB'] })
    expect(res.status).toBe(500)
    expect(res.body.error).toBe('Internal server error')
  })
})

describe('the queue consumer (SYN-047)', () => {
  async function deliver(queue: string, body: unknown) {
    const batch = createMessageBatch(queue, [{ id: 'm1', timestamp: new Date(), attempts: 1, body }])
    const ctx = createExecutionContext()
    await worker.queue(batch, { ...env, SENTRY_DSN: DSN } as unknown as Env, ctx)
    return getQueueResult(batch, ctx)
  }
  const message = () => ({ type: 'process-resume', candidateId, companyId, jobId, r2Key: `resumes/${companyId}/${jobId}/${candidateId}.docx`, fileType: 'docx' })

  it('reports a message that used up its retries, with the candidate it was for', async () => {
    await env.DB.prepare("UPDATE candidates SET processing_status = 'queued' WHERE id = ?").bind(candidateId).run()
    const result = await deliver('synthire-resume-jobs-test-dlq', message())
    expect(result.explicitAcks).toEqual(['m1'])

    const sent = events()
    expect(sent).toHaveLength(1)
    expect(sent[0].tags.where).toBe('queue')
    expect(sent[0].extra).toMatchObject({ candidateId, type: 'process-resume', queue: 'synthire-resume-jobs-test-dlq' })
  })

  it('reports a malformed message — nothing sends one on purpose — and still acks it', async () => {
    const result = await deliver('synthire-resume-jobs-test', { type: 'nonsense' })
    expect(result.explicitAcks).toEqual(['m1'])
    expect(events().map((e) => e.exception.values[0].value)).toEqual(['Queue message is malformed and was dropped'])
  })

  it('does not report a resume the user can fix: a missing file is a failed upload, not an error', async () => {
    await env.DB.prepare("UPDATE candidates SET processing_status = 'queued' WHERE id = ?").bind(candidateId).run()
    // No file in storage for this message.
    const result = await deliver('synthire-resume-jobs-test', message())
    expect(result.explicitAcks).toEqual(['m1'])
    expect((await env.DB.prepare('SELECT processing_status AS s FROM candidates WHERE id = ?').bind(candidateId).first<{ s: string }>())?.s).toBe('error')
    expect(events()).toEqual([])
  })

  /** A resume whose file is there, delivered while the AI fails: a failure the queue retries. */
  async function deliverWithAiDown(attempts: number) {
    await env.DB.prepare("UPDATE candidates SET processing_status = 'queued' WHERE id = ?").bind(candidateId).run()
    await env.RESUME_BUCKET.put(`resumes/${companyId}/${jobId}/${candidateId}.docx`, DOCX_BYTES)
    const batch = createMessageBatch('synthire-resume-jobs-test', [{ id: 'm1', timestamp: new Date(), attempts, body: message() }])
    const ctx = createExecutionContext()
    await worker.queue(batch, { ...env, SENTRY_DSN: DSN, AI: stubAi({ failOn: 'parse' }).ai, VECTORIZE: stubVectorize().index } as unknown as Env, ctx)
    return getQueueResult(batch, ctx)
  }

  it('does not report a failure that will be retried', async () => {
    const result = await deliverWithAiDown(1)
    expect(result.retryMessages).toEqual([{ msgId: 'm1' }])
    expect(events()).toEqual([])
  })

  // The dead-letter report says THAT a message died. The last attempt says WHY.
  it('reports the real error of the last attempt, before the message goes to the dead-letter queue', async () => {
    const result = await deliverWithAiDown(QUEUE_MAX_RETRIES + 1)
    expect(result.retryMessages).toEqual([{ msgId: 'm1' }])

    const sent = events()
    expect(sent).toHaveLength(1)
    expect(sent[0].exception.values[0]).toMatchObject({ type: 'ModelsExhaustedError' })
    expect(sent[0].extra).toMatchObject({ candidateId, attempts: QUEUE_MAX_RETRIES + 1 })
  })
})

describe('the cron (SYN-047)', () => {
  it('reports a failure of the email queue run, naming the task', async () => {
    const ctx = createExecutionContext()
    // A provider name nobody implements stops the run before any email is claimed.
    await worker.scheduled(createScheduledController() as unknown as ScheduledEvent, { ...env, SENTRY_DSN: DSN, EMAIL_PROVIDER: 'carrier-pigeon' } as unknown as Env, ctx)
    await waitOnExecutionContext(ctx)

    const sent = events()
    expect(sent).toHaveLength(1)
    expect(sent[0].tags.where).toBe('scheduled')
    expect(sent[0].extra.task).toBe('processEmailQueue')
  })

  it('reports nothing when the run succeeds', async () => {
    const ctx = createExecutionContext()
    await worker.scheduled(createScheduledController() as unknown as ScheduledEvent, { ...env, SENTRY_DSN: DSN } as unknown as Env, ctx)
    await waitOnExecutionContext(ctx)
    expect(events()).toEqual([])
  })
})
