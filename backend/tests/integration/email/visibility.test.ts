import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { processEmailQueue } from '../../../src/services/email/queue'
import { resetSendBudget } from '../../../src/services/observability/report'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, seedUser, insertQueuedEmail, signTestToken, authHeader, testId } from '../../setup/factories'

/**
 * SYN-067. Every row the email queue wrote to `email_logs` had no company,
 * because a queued email did not record which company it was for. The log and
 * the statistics are read per company, so both were always empty — and when
 * email stopped for months (SYN-004) nothing told anyone.
 */
const DSN = 'https://publickey@o1.ingest.sentry.io/77'
const SENTRY = 'https://o1.ingest.sentry.io/api/77/envelope/'

let companyId: string
let token: string
let fetchSpy: ReturnType<typeof vi.spyOn>

/** The provider answers 200 unless a test says otherwise; Sentry always answers. */
let providerAnswer: () => Promise<Response>

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM email_queue').run()
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: companyId, role: 'recruiter' })
  resetSendBudget()
  providerAnswer = async () => new Response(JSON.stringify({ id: 'stub', messageId: 'stub' }), { status: 200 })
  // A test never sends real email, and never reaches Sentry.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) =>
    String(input) === SENTRY ? new Response('{"id":"x"}', { status: 200 }) : providerAnswer())
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

const testEnv = (over: Partial<Env> = {}) => ({ ...env, ...over }) as unknown as Env
const address = (name: string) => `${testId(name)}@mail-test.dev`

type LogRow = { company_id: string | null; recipient_email: string; status: string; error_message: string | null }
const logsFor = async (recipient: string) =>
  (await env.DB.prepare('SELECT company_id, recipient_email, status, error_message FROM email_logs WHERE recipient_email = ? ORDER BY rowid').bind(recipient).all<LogRow>()).results

type ApiLog = { id: string; recipient_email: string; email_type: string; status: string; error_message: string | null; created_at: string }
async function api(path: string, t: string | null = token) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(`https://test.local${path}`, { headers: t ? authHeader(t) : {} }), testEnv(), ctx)
  await waitOnExecutionContext(ctx)
  return { status: res.status, body: (await res.json()) as { data: { items: ApiLog[]; pagination: { total: number; has_more: boolean } } & Record<string, number>; details?: unknown } }
}
const listed = async (query = '', t = token) => (await api(`/api/email/logs${query}`, t)).body.data.items

describe('a queued email carries its company to the log (SYN-067)', () => {
  it('happy path: an email sent for a company is logged for that company, and its recruiter can list it', async () => {
    const to = address('sent')
    await insertQueuedEmail(env.DB, { recipient_email: to, company_id: companyId })
    await processEmailQueue(testEnv())

    expect(await logsFor(to)).toEqual([{ company_id: companyId, recipient_email: to, status: 'sent', error_message: null }])
    const items = await listed()
    expect(items.map((l) => [l.recipient_email, l.status])).toEqual([[to, 'sent']])
  })

  it('positive variants: an email closed without a send (a reserved test address) is logged as skipped, with the reason', async () => {
    const to = `${testId('skipped')}@example.com`
    await insertQueuedEmail(env.DB, { recipient_email: to, company_id: companyId })
    await processEmailQueue(testEnv())

    const [log] = await listed('?status=skipped')
    expect(log).toMatchObject({ recipient_email: to, status: 'skipped' })
    expect(log.error_message).toMatch(/reserved/i)
  })

  it('positive variants: a send that fails is logged as failed, with what the provider said', async () => {
    providerAnswer = async () => new Response('{"message":"sender not verified"}', { status: 403 })
    const to = address('failed')
    await insertQueuedEmail(env.DB, { recipient_email: to, company_id: companyId, max_retries: 1 })
    await processEmailQueue(testEnv())

    const failed = await listed('?status=failed')
    expect(failed.length).toBeGreaterThan(0)
    expect(failed.every((l) => l.recipient_email === to)).toBe(true)
    expect(failed[0].error_message).toMatch(/403|sender not verified/i)
    // The filter filters: nothing here was sent.
    expect(await listed('?status=sent')).toEqual([])
  })

  it('counts them for the company: the statistics are no longer all zero', async () => {
    await insertQueuedEmail(env.DB, { recipient_email: address('one'), company_id: companyId })
    await insertQueuedEmail(env.DB, { recipient_email: address('two'), company_id: companyId })
    await processEmailQueue(testEnv())

    const stats = (await api('/api/analytics/email-stats')).body.data
    expect(stats).toMatchObject({ total: 2, sent: 2, failed: 0 })
  })

  it('error contract: another company never sees the row, and an email for no company is seen by nobody', async () => {
    const mine = address('mine')
    const nobodys = address('nobody')
    await insertQueuedEmail(env.DB, { recipient_email: mine, company_id: companyId })
    await insertQueuedEmail(env.DB, { recipient_email: nobodys, company_id: null })
    await processEmailQueue(testEnv())

    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect(await listed('', otherToken)).toEqual([])
    expect((await listed()).map((l) => l.recipient_email)).toEqual([mine])
    expect((await logsFor(nobodys))[0].company_id).toBeNull()
  })

  it('error contract: the log needs a recruiter — 401 without a token, 403 for an interviewer', async () => {
    expect((await api('/api/email/logs', null)).status).toBe(401)
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const interviewer = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    expect((await api('/api/email/logs', interviewer)).status).toBe(403)
  })
})

describe('GET /api/email/logs — the list itself (SYN-067)', () => {
  it('boundaries: pages of at most 100; the newest first; a page past the end is empty', async () => {
    for (let i = 0; i < 3; i++) await insertQueuedEmail(env.DB, { recipient_email: address(`p${i}`), company_id: companyId })
    await processEmailQueue(testEnv())

    const first = (await api('/api/email/logs?limit=2')).body.data
    expect(first.items).toHaveLength(2)
    expect(first.pagination).toMatchObject({ total: 3, has_more: true })
    expect((await api('/api/email/logs?limit=2&page=3')).body.data.items).toEqual([])
    expect((await api('/api/email/logs?limit=100')).status).toBe(200)
  })

  it('invalid input: a limit over 100, a page of 0 and a status that does not exist are refused with 422', async () => {
    for (const query of ['?limit=101', '?limit=0', '?page=0', '?status=lost-in-the-post']) {
      expect((await api(`/api/email/logs${query}`)).status, query).toBe(422)
    }
  })

  it('empty: a company with no email has an empty log and zero counts', async () => {
    expect(await listed()).toEqual([])
    expect((await api('/api/analytics/email-stats')).body.data).toMatchObject({ total: 0, sent: 0, failed: 0 })
  })
})

describe('every sender names the company (SYN-067)', () => {
  const queued = async (recipient: string) =>
    (await env.DB.prepare('SELECT email_type, company_id FROM email_queue WHERE recipient_email = ?').bind(recipient).all<{ email_type: string; company_id: string | null }>()).results

  async function post(path: string, body: unknown, t: string | null = token) {
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request(`https://test.local${path}`, {
      method: 'POST', headers: { ...(t ? authHeader(t) : {}), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), testEnv(), ctx)
    await waitOnExecutionContext(ctx)
    return res
  }

  it('a team invitation', async () => {
    const to = `${testId('invitee')}@example.com`
    expect((await post('/api/team/invitations', { email: to })).status).toBe(201)
    expect(await queued(to)).toEqual([{ email_type: 'team_invite', company_id: companyId }])
  })

  it('a password reset', async () => {
    const email = `${testId('reset')}@example.com`.toLowerCase()
    const signup = await post('/api/auth/signup', { email, password: 'a password 123', name: 'R', company_name: 'Reset Co' }, null)
    const company = ((await signup.json()) as { data: { company: { id: string } } }).data.company.id
    expect((await post('/api/auth/forgot-password', { email }, null)).status).toBe(200)
    expect(await queued(email)).toEqual([{ email_type: 'password_reset', company_id: company }])
  })
})

describe('a run of failures reaches the operator (SYN-067)', () => {
  const reports = () => (fetchSpy.mock.calls as unknown as [string, RequestInit][])
    .filter(([url]) => String(url) === SENTRY)
    .map(([, init]) => JSON.parse(String(init.body).split('\n')[2]) as { exception: { values: { value: string }[] }; extra: Record<string, unknown>; tags: Record<string, string> })

  it('reports once when emails fail for good in a run: how many, and the first reason — not who they were for', async () => {
    providerAnswer = async () => new Response('{"message":"Maximum credits exceeded"}', { status: 401 })
    const a = address('a'); const b = address('b')
    await insertQueuedEmail(env.DB, { recipient_email: a, company_id: companyId, max_retries: 1 })
    await insertQueuedEmail(env.DB, { recipient_email: b, company_id: companyId, max_retries: 1 })
    await processEmailQueue(testEnv({ SENTRY_DSN: DSN }))

    const sent = reports()
    expect(sent).toHaveLength(1)
    expect(sent[0].tags.where).toBe('scheduled')
    expect(sent[0].extra).toMatchObject({ task: 'processEmailQueue', failed: 2 })
    expect(String(sent[0].extra.firstReason)).toMatch(/Maximum credits exceeded|401/)
    expect(JSON.stringify(sent[0])).not.toContain(a)
    expect(JSON.stringify(sent[0])).not.toContain(b)
  })

  it('does not report a failure that will be retried, or a run where everything was sent', async () => {
    await insertQueuedEmail(env.DB, { recipient_email: address('fine'), company_id: companyId })
    await processEmailQueue(testEnv({ SENTRY_DSN: DSN }))
    expect(reports()).toEqual([])

    providerAnswer = async () => new Response('{"message":"upstream down"}', { status: 500 })
    await insertQueuedEmail(env.DB, { recipient_email: address('retry'), company_id: companyId, max_retries: 3 })
    await processEmailQueue(testEnv({ SENTRY_DSN: DSN }))
    expect(reports()).toEqual([])
  })
})
