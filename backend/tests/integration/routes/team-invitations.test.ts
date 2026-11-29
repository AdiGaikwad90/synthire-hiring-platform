import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { createInterviewType } from '../../../src/db/queries/interviews'
import { renderTemplate } from '../../../src/services/email/templates'
import { processEmailQueue } from '../../../src/services/email/queue'
import type { Env } from '../../../src/types/bindings'
import type { EmailType, TemplateData } from '../../../src/types/email'
import { seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, insertInterview, signTestToken, authHeader } from '../../setup/factories'

/**
 * SYN-003. Nobody could invite an interviewer: signup always made a new
 * company with the user as its recruiter, so an interviewer could never be in
 * the recruiter's company, and the "magic link" sent to one was a link to a
 * page behind a login they could not get.
 *
 * A recruiter now invites by email; the invitee opens the emailed link, sets a
 * name and a password, and becomes an interviewer in the inviter's company.
 */
let token: string
let companyId: string
let recruiterId: string
let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
  // A test must never send real email, whatever drains the queue.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})
afterEach(() => fetchSpy.mockRestore())

type Json = { success: boolean; data: any; error?: string; details?: { fieldErrors: Record<string, string[]> } }
async function call(method: string, path: string, body?: unknown, t: string | null = token, over: Partial<Env> = {}) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...(t ? authHeader(t) : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...env, ...over } as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  return { status: res.status, body: (await res.json()) as Json, cookies: res.headers.get('Set-Cookie') ?? '' }
}

const uniqueEmail = (name = 'dana') => `${name}.${Math.abs(hash(`${companyId}${name}`))}@example.com`
function hash(s: string) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0; return h }

/** The invitation emails queued for an address, newest last, with the token taken from the link. */
async function invitesQueuedFor(email: string) {
  const rows = (await env.DB.prepare("SELECT email_type, template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'team_invite' ORDER BY rowid")
    .bind(email).all<{ email_type: EmailType; template_data: string }>()).results
  return rows.map((r) => {
    const data = JSON.parse(r.template_data) as { inviteUrl: string }
    // The test origin is http://localhost, which email links refuse (https only), so render as production would.
    const asSent = { ...data, inviteUrl: data.inviteUrl.replace('http://localhost:3000', 'https://app.example.com') }
    return { data, asSent, token: data.inviteUrl.split('/invite/')[1], rendered: renderTemplate(r.email_type, asSent as unknown as TemplateData) }
  })
}
const invite = (email: string, t = token) => call('POST', '/api/team/invitations', { email }, t)
const accept = (inviteToken: string, over: Record<string, unknown> = {}) =>
  call('POST', '/api/auth/accept-invite', { token: inviteToken, name: 'Dana Cho', password: 'correct horse battery', ...over }, null)
const pending = async (t = token) => (await call('GET', '/api/team', undefined, t)).body.data.invitations as { id: string; email: string; role: string }[]
const users = (email: string) => env.DB.prepare('SELECT id, company_id, role, name FROM users WHERE email = ?').bind(email).first<{ id: string; company_id: string; role: string; name: string }>()

describe('POST /api/team/invitations — invite an interviewer (SYN-003)', () => {
  it('happy path: creates a pending invitation and queues one email with a link to accept it', async () => {
    const email = uniqueEmail()
    const res = await invite(email)
    expect(res.status).toBe(201)
    expect(res.body.data).toMatchObject({ email, role: 'interviewer' })

    expect(await pending()).toMatchObject([{ email, role: 'interviewer' }])
    const mails = await invitesQueuedFor(email)
    expect(mails).toHaveLength(1)
    expect(mails[0].data.inviteUrl).toMatch(/^http:\/\/localhost:3000\/invite\/[A-Za-z0-9_-]{40,}$/)
    expect(mails[0].rendered.html).toContain(`href="${mails[0].asSent.inviteUrl}"`)
    expect(mails[0].rendered.subject).toMatch(/invited you to join/)
  })

  it('happy path: the token is not stored — only its hash', async () => {
    const email = uniqueEmail()
    await invite(email)
    const [{ token: inviteToken }] = await invitesQueuedFor(email)
    const row = await env.DB.prepare('SELECT * FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, email).first<Record<string, unknown>>()
    expect(JSON.stringify(row)).not.toContain(inviteToken)
    expect(String(row?.token_hash)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('positive variants: the address is trimmed and lower-cased, and an admin can invite too', async () => {
    const email = uniqueEmail('mixed')
    expect((await invite(`  ${email.toUpperCase()} `)).body.data.email).toBe(email)

    const adminId = await seedUser(env.DB, companyId, 'admin')
    const admin = await signTestToken(env.JWT_SECRET, { sub: adminId, company_id: companyId, role: 'admin' })
    expect((await invite(uniqueEmail('byadmin'), admin)).status).toBe(201)
  })

  it('positive variants: inviting the same address again sends a new link and the old one stops working', async () => {
    const email = uniqueEmail()
    await invite(email)
    const [first] = await invitesQueuedFor(email)
    expect((await invite(email)).status).toBe(201)
    expect(await pending()).toHaveLength(1)

    const [second] = (await invitesQueuedFor(email)).slice(-1)
    expect(second.token).not.toBe(first.token)
    expect((await call('GET', `/api/auth/invitations/${first.token}`, undefined, null)).status).toBe(404)
    expect((await call('GET', `/api/auth/invitations/${second.token}`, undefined, null)).status).toBe(200)
  })

  it('boundaries: a company can hold 25 pending invitations; the 26th is refused and nothing is queued for it', async () => {
    for (let i = 0; i < 25; i++) expect((await invite(uniqueEmail(`p${i}`))).status, String(i)).toBe(201)
    const over = uniqueEmail('p25')
    const res = await invite(over)
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/25 pending invitations/)
    expect(await invitesQueuedFor(over)).toHaveLength(0)
    expect(await pending()).toHaveLength(25)
  })

  it('invalid input: something that is not an email address is refused with field detail and nothing is written', async () => {
    for (const bad of [{}, { email: '' }, { email: 'not-an-email' }, { email: 42 }, { email: 'a@b.c\r\nBcc: x@y.z' }]) {
      const res = await call('POST', '/api/team/invitations', bad)
      expect(res.status, JSON.stringify(bad)).toBe(422)
      expect(res.body.details?.fieldErrors.email?.[0], JSON.stringify(bad)).toBeTruthy()
    }
    expect(await pending()).toEqual([])
  })

  it('error contract: someone already on the team, or with an account in another company, cannot be invited', async () => {
    const memberId = await seedUser(env.DB, companyId, 'interviewer')
    const member = (await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(memberId).first<{ email: string }>())!.email
    const onTeam = await invite(member)
    expect(onTeam.status).toBe(409)
    expect(onTeam.body.error).toMatch(/already on your team/)

    const other = await seedCompanyAndRecruiter(env.DB)
    const elsewhere = (await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(other.recruiterId).first<{ email: string }>())!.email
    const res = await invite(elsewhere)
    expect(res.status).toBe(409)
    expect(await pending()).toEqual([])
    expect(await invitesQueuedFor(elsewhere)).toHaveLength(0)
  })

  it('error contract: 401 without a token, 403 for an interviewer — and nothing is written', async () => {
    const email = uniqueEmail()
    expect((await call('POST', '/api/team/invitations', { email }, null)).status).toBe(401)
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const interviewer = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    expect((await invite(email, interviewer)).status).toBe(403)
    expect((await call('GET', '/api/team', undefined, interviewer)).status).toBe(403)
    expect(await pending()).toEqual([])
  })
})

describe('an invitation email that has not gone out yet (SYN-003)', () => {
  const queuedCount = async (email: string) =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ? AND email_type = 'team_invite' AND status = 'pending'").bind(email).first<{ n: number }>())!.n

  it('happy path: withdrawing the invitation removes its unsent email — a dead link is never sent', async () => {
    const email = uniqueEmail('withdrawn')
    await invite(email)
    expect(await queuedCount(email)).toBe(1)
    const [{ id }] = await pending()
    await call('DELETE', `/api/team/invitations/${id}`)
    expect(await queuedCount(email)).toBe(0)
  })

  it('positive variants: inviting again replaces the unsent email, so only the working link is queued', async () => {
    const email = uniqueEmail('twice')
    await invite(email)
    await invite(email)
    expect(await queuedCount(email)).toBe(1)
    const [latest] = (await invitesQueuedFor(email)).slice(-1)
    expect((await call('GET', `/api/auth/invitations/${latest.token}`, undefined, null)).status).toBe(200)
  })

  it('boundaries: another company\'s invitation to the same address, and an email already sent, are left alone', async () => {
    const email = uniqueEmail('shared')
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    await invite(email, otherToken)
    await invite(email)
    await env.DB.prepare("UPDATE email_queue SET status = 'sent' WHERE recipient_email = ? AND rowid = (SELECT MAX(rowid) FROM email_queue WHERE recipient_email = ?)").bind(email, email).run()

    const [{ id }] = await pending()
    await call('DELETE', `/api/team/invitations/${id}`)
    // Theirs is still waiting; ours was already sent and stays as a record.
    expect(await queuedCount(email)).toBe(1)
    expect(await pending(otherToken)).toHaveLength(1)
  })
})

describe('accepting an invitation (SYN-003)', () => {
  async function invited(name = 'dana') {
    const email = uniqueEmail(name)
    await invite(email)
    return { email, token: (await invitesQueuedFor(email)).at(-1)!.token }
  }

  it('happy path: the link shows who invites to which company, without needing a login', async () => {
    const { email, token: inviteToken } = await invited()
    const res = await call('GET', `/api/auth/invitations/${inviteToken}`, undefined, null)
    expect(res.status).toBe(200)
    const company = await env.DB.prepare('SELECT name FROM companies WHERE id = ?').bind(companyId).first<{ name: string }>()
    expect(res.body.data).toMatchObject({ email, role: 'interviewer', company_name: company!.name })
    // Nothing but what the page shows: no ids, no token hash.
    expect(Object.keys(res.body.data).sort()).toEqual(['company_name', 'email', 'expires_at', 'invited_by', 'role'])
  })

  it('happy path: accepting creates an interviewer in the inviting company and signs them in', async () => {
    const { email, token: inviteToken } = await invited()
    const res = await accept(inviteToken)
    expect(res.status).toBe(201)
    expect(res.body.data.user).toMatchObject({ email, name: 'Dana Cho', role: 'interviewer', company_id: companyId })
    expect(res.body.data.token).toBeTruthy()
    expect(res.cookies).toMatch(/synthire_refresh=/)

    expect(await users(email)).toMatchObject({ company_id: companyId, role: 'interviewer', name: 'Dana Cho' })
    const me = await call('GET', '/api/auth/me', undefined, res.body.data.token)
    expect(me.status).toBe(200)

    // They can sign in again later with the password they chose.
    const login = await call('POST', '/api/auth/login', { email, password: 'correct horse battery' }, null)
    expect(login.status).toBe(200)
    expect(login.body.data.user.role).toBe('interviewer')
  })

  it('happy path: the team list then shows the member and no pending invitation', async () => {
    const { email, token: inviteToken } = await invited()
    await accept(inviteToken)
    const team = (await call('GET', '/api/team')).body.data
    expect(team.invitations).toEqual([])
    expect(team.members.map((m: { email: string; role: string }) => `${m.email}:${m.role}`)).toContain(`${email}:interviewer`)
    expect(JSON.stringify(team)).not.toMatch(/password|token_hash/)
  })

  it('positive variants: interviews already scheduled for that address become theirs', async () => {
    const { email, token: inviteToken } = await invited()
    const jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
    const candidateId = await insertCandidate(env.DB, companyId, jobId)
    const interviewId = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    await env.DB.prepare('UPDATE interviews SET interviewer_id = NULL, interviewer_email = ? WHERE id = ?').bind(email.toUpperCase(), interviewId).run()

    const res = await accept(inviteToken)
    const row = await env.DB.prepare('SELECT interviewer_id, interviewer_email FROM interviews WHERE id = ?').bind(interviewId).first<{ interviewer_id: string | null; interviewer_email: string | null }>()
    expect(row).toEqual({ interviewer_id: res.body.data.user.id, interviewer_email: null })

    const mine = await call('GET', '/api/interviews', undefined, res.body.data.token)
    expect(mine.body.data.items.map((i: { id: string }) => i.id)).toEqual([interviewId])
  })

  it('boundaries: an invitation works once', async () => {
    const { token: inviteToken } = await invited()
    expect((await accept(inviteToken)).status).toBe(201)
    const again = await accept(inviteToken, { name: 'Someone Else' })
    expect(again.status).toBe(410)
    expect((await call('GET', `/api/auth/invitations/${inviteToken}`, undefined, null)).status).toBe(410)
  })

  it('boundaries: an invitation that has expired is refused and creates nothing', async () => {
    const { email, token: inviteToken } = await invited()
    await env.DB.prepare("UPDATE invitations SET expires_at = '2020-01-01T00:00:00.000Z' WHERE company_id = ? AND email = ?").bind(companyId, email).run()
    expect((await call('GET', `/api/auth/invitations/${inviteToken}`, undefined, null)).status).toBe(410)
    const res = await accept(inviteToken)
    expect(res.status).toBe(410)
    expect(res.body.error).toMatch(/expired/i)
    expect(await users(email)).toBeNull()
  })

  it('boundaries: a revoked invitation is refused, leaves the pending list, and only its own company can revoke it', async () => {
    const { email, token: inviteToken } = await invited()
    const [{ id }] = await pending()

    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await call('DELETE', `/api/team/invitations/${id}`, undefined, otherToken)).status).toBe(404)
    expect(await pending(otherToken)).toEqual([])
    expect(await pending()).toHaveLength(1)

    expect((await call('DELETE', `/api/team/invitations/${id}`)).status).toBe(200)
    expect(await pending()).toEqual([])
    expect((await accept(inviteToken)).status).toBe(410)
    expect(await users(email)).toBeNull()
    expect((await call('DELETE', `/api/team/invitations/${id}`)).status).toBe(404)
  })

  it('invalid input: a weak password, a missing name or a missing token is refused, and the invitation still works afterwards', async () => {
    const { email, token: inviteToken } = await invited()
    for (const [over, field] of [[{ password: 'short' }, 'password'], [{ name: '' }, 'name'], [{ name: 'x'.repeat(101) }, 'name'], [{ token: '' }, 'token']] as const) {
      const res = await accept(inviteToken, over)
      expect(res.status, field).toBe(422)
      expect(res.body.details?.fieldErrors[field]?.[0], field).toBeTruthy()
    }
    expect(await users(email)).toBeNull()
    expect((await accept(inviteToken)).status).toBe(201)
  })

  it('invalid input: a token nobody issued is a 404, for the link and for accepting', async () => {
    for (const bad of ['nope', 'x'.repeat(64), "' OR '1'='1"]) {
      expect((await call('GET', `/api/auth/invitations/${encodeURIComponent(bad)}`, undefined, null)).status, bad).toBe(404)
      expect((await accept(bad)).status, bad).toBe(404)
    }
  })

  it('error contract: if the address got an account in the meantime, accepting is refused and the account is untouched', async () => {
    const { email, token: inviteToken } = await invited()
    const other = await seedCompanyAndRecruiter(env.DB)
    await env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(email, other.recruiterId).run()

    const res = await accept(inviteToken)
    expect(res.status).toBe(409)
    expect(await users(email)).toMatchObject({ company_id: other.companyId, role: 'recruiter' })
  })

  it('error contract: the role comes from the invitation, never from the request', async () => {
    const { email, token: inviteToken } = await invited()
    const res = await accept(inviteToken, { role: 'admin', company_id: 'another-company' })
    expect(res.status).toBe(201)
    expect(await users(email)).toMatchObject({ role: 'interviewer', company_id: companyId })
  })
})

/**
 * The accept request reads the invitation, hashes the password (about 100 ms),
 * then writes. Anything can happen in between: these run a competing write
 * just before the request's own batch.
 */
describe('accepting an invitation — something else happens first (SYN-003)', () => {
  /** The database, with `before()` run once just ahead of the first batch. */
  const racing = (before: () => Promise<unknown>) => {
    let done = false
    return {
      DB: new Proxy(env.DB, {
        get(target, prop) {
          if (prop === 'batch') {
            return async (statements: D1PreparedStatement[]) => {
              if (!done) { done = true; await before() }
              return target.batch(statements)
            }
          }
          const value = Reflect.get(target, prop)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }),
    } as Partial<Env>
  }
  const acceptWhile = (inviteToken: string, before: () => Promise<unknown>) =>
    call('POST', '/api/auth/accept-invite', { token: inviteToken, name: 'Dana Cho', password: 'correct horse battery' }, null, racing(before))

  async function invitedWithInterview() {
    const email = uniqueEmail('racer')
    await invite(email)
    const inviteToken = (await invitesQueuedFor(email)).at(-1)!.token
    const jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
    const candidateId = await insertCandidate(env.DB, companyId, jobId)
    const interviewId = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    await env.DB.prepare('UPDATE interviews SET interviewer_id = NULL, interviewer_email = ? WHERE id = ?').bind(email, interviewId).run()
    const interviewer = () => env.DB.prepare('SELECT interviewer_id, interviewer_email FROM interviews WHERE id = ?').bind(interviewId).first()
    return { email, inviteToken, interviewer }
  }

  it('withdrawn in between: refused, no account, and the waiting interview keeps its interviewer address', async () => {
    const { email, inviteToken, interviewer } = await invitedWithInterview()
    const [{ id }] = await pending()
    const res = await acceptWhile(inviteToken, () => call('DELETE', `/api/team/invitations/${id}`))
    expect(res.status).toBe(410)
    expect(res.body.error).toMatch(/withdrawn/i)
    expect(await users(email)).toBeNull()
    expect(await interviewer()).toEqual({ interviewer_id: null, interviewer_email: email })
  })

  it('sent again in between: the old link is refused, no account, and the new link still works', async () => {
    const { email, inviteToken } = await invitedWithInterview()
    const res = await acceptWhile(inviteToken, () => invite(email))
    expect(res.status).toBe(410)
    expect(await users(email)).toBeNull()

    const fresh = (await invitesQueuedFor(email)).at(-1)!.token
    expect(fresh).not.toBe(inviteToken)
    expect((await accept(fresh)).status).toBe(201)
  })

  it('expired in between: refused, no account', async () => {
    const { email, inviteToken } = await invitedWithInterview()
    const res = await acceptWhile(inviteToken, () =>
      env.DB.prepare("UPDATE invitations SET expires_at = '2020-01-01T00:00:00.000Z' WHERE company_id = ? AND email = ?").bind(companyId, email).run())
    expect(res.status).toBe(410)
    expect(await users(email)).toBeNull()
  })

  it('accepted by another request in between: one account, and this request is told so', async () => {
    const { email, inviteToken, interviewer } = await invitedWithInterview()
    let first: Awaited<ReturnType<typeof accept>> | undefined
    const second = await acceptWhile(inviteToken, async () => { first = await accept(inviteToken) })
    expect(first!.status).toBe(201)
    expect([409, 410]).toContain(second.status)
    const rows = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).all()
    expect(rows.results).toHaveLength(1)
    expect(await interviewer()).toEqual({ interviewer_id: first!.body.data.user.id, interviewer_email: null })
  })

  it('a failure in the middle of the write undoes all of it — the invitation is not used up', async () => {
    const { email, inviteToken, interviewer } = await invitedWithInterview()
    // The claim and the user insert succeed; the third statement of the batch fails.
    await env.DB.prepare("CREATE TRIGGER fail_prefs BEFORE INSERT ON email_preferences BEGIN SELECT RAISE(ABORT, 'simulated failure'); END").run()
    try {
      const res = await accept(inviteToken)
      expect(res.status).toBe(500)
      expect(JSON.stringify(res.body)).not.toMatch(/simulated failure|SQLITE|D1_/)
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_prefs').run()
    }
    expect(await users(email)).toBeNull()
    expect(await interviewer()).toEqual({ interviewer_id: null, interviewer_email: email })
    expect((await accept(inviteToken)).status).toBe(201)
  })

  it('a database failure is a server error — not "you already have an account"', async () => {
    const { email, inviteToken } = await invitedWithInterview()
    const res = await acceptWhile(inviteToken, async () => { throw new Error('D1_ERROR: Network connection lost') })
    expect(res.status).toBe(500)
    expect(res.body.error ?? '').not.toMatch(/already has/i)
    expect(await users(email)).toBeNull()
    // Nothing was spent: the invitation still works.
    expect((await accept(inviteToken)).status).toBe(201)
  })
})

describe('the invitation link in the email queue (SYN-003)', () => {
  const dataOf = async (email: string) =>
    (await env.DB.prepare("SELECT status, retry_count, template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'team_invite' ORDER BY rowid DESC LIMIT 1").bind(email).first<{ status: string; retry_count: number; template_data: string }>())!
  /** The queue sends 10 a run and other tests leave rows behind: run it until this address has had its turn. */
  async function runQueueFor(email: string) {
    for (let i = 0; i < 40; i++) {
      const row = await dataOf(email)
      if (row.status !== 'pending' || row.retry_count > 0) return row
      await processEmailQueue(env as unknown as Env)
    }
    return dataOf(email)
  }

  it('is removed once the email has been sent — the link is a credential and must not sit in the database', async () => {
    const email = `sendable.${Math.abs(hash(companyId))}@synthire-mail-test.dev`
    await invite(email)
    const before = await dataOf(email)
    expect(before.template_data).toContain('/invite/')
    const inviteToken = (await invitesQueuedFor(email)).at(-1)!.token

    const after = await runQueueFor(email)
    expect(after.status).toBe('sent')
    expect(after.template_data).not.toContain(inviteToken)
    expect(after.template_data).not.toContain('/invite/')
    // The rest stays, as a record of what was sent.
    expect(JSON.parse(after.template_data)).toMatchObject({ companyName: expect.any(String) })
    // And the link itself still works for the person who received it.
    expect((await call('GET', `/api/auth/invitations/${inviteToken}`, undefined, null)).status).toBe(200)
  })

  it('is removed when the email is closed without a send (a reserved test address)', async () => {
    const email = uniqueEmail('skipped')
    await invite(email)
    const after = await runQueueFor(email)
    expect(after.status).toBe('skipped')
    expect(after.template_data).not.toContain('/invite/')
  })

  it('stays while the email still has to be retried', async () => {
    const email = `retry.${Math.abs(hash(companyId))}@synthire-mail-test.dev`
    await invite(email)
    fetchSpy.mockResolvedValue(new Response('{"message":"upstream down"}', { status: 500 }))
    const after = await runQueueFor(email)
    expect(after.retry_count).toBeGreaterThan(0)
    expect(after.status).toBe('pending')
    expect(after.template_data).toContain('/invite/')
  })
})

describe('POST /api/interviews — an interviewer who is not on the team yet (SYN-003)', () => {
  let jobId: string
  let candidateId: string
  beforeEach(async () => {
    jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Data Engineer' }))).id
    candidateId = await insertCandidate(env.DB, companyId, jobId, 'Dana Cho')
  })
  const schedule = (interviewer_email: string) =>
    call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, interviewer_email, scheduled_at: '2030-06-01T10:00:00.000Z', timezone: 'UTC' })
  /** A real-looking address: scheduling sends at once, and a reserved test address is never sent. */
  const sendable = (name: string) => `${name}.${Math.abs(hash(companyId))}@synthire-mail-test.dev`
  /** The invitation emails handed to the provider for an address: the token from the link, and the HTML. */
  const invitesSentTo = (email: string) =>
    (fetchSpy.mock.calls as unknown as [unknown, RequestInit | undefined][])
      .map((call) => String(call[1]?.body ?? ''))
      .filter((body: string) => body.includes(email) && body.includes('invited you to join'))
      .map((body: string) => ({ html: body, token: (body.match(/invite&#x2F;([A-Za-z0-9_-]{40,})/) ?? [])[1] }))
  const magicLinksFor = async (email: string) =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ? AND email_type = 'magic_link'").bind(email).first<{ n: number }>())!.n

  it('happy path: they are invited to join — not sent a link that needs a login they do not have', async () => {
    const email = sendable('newcomer')
    const res = await schedule(email)
    expect(res.status).toBe(201)
    expect(await pending()).toMatchObject([{ email }])
    expect(invitesSentTo(email)).toHaveLength(1)
    expect(await magicLinksFor(email)).toBe(0)

    // Accepting gives them the interview that was waiting.
    const [{ token: inviteToken }] = invitesSentTo(email)
    const accepted = await accept(inviteToken)
    const mine = await call('GET', '/api/interviews', undefined, accepted.body.data.token)
    expect(mine.body.data.items.map((i: { id: string }) => i.id)).toEqual([res.body.data.id])
  })

  it('happy path: the invitation says what they are asked to do — who, for which job, and when', async () => {
    const email = sendable('briefed')
    await schedule(email)
    const [{ html }] = invitesSentTo(email)
    expect(html).toContain('Dana Cho')
    expect(html).toContain('Data Engineer')
    expect(html).toMatch(/June 1, 2030|Jun 1, 2030/)
  })

  it('positive variants: a second interview for someone still invited leaves their link alone and sends nothing more', async () => {
    const email = sendable('panel')
    await schedule(email)
    const [{ token: firstLink }] = invitesSentTo(email)
    const again = await schedule(email)
    expect(again.status).toBe(201)

    expect(invitesSentTo(email)).toHaveLength(1)
    expect((await call('GET', `/api/auth/invitations/${firstLink}`, undefined, null)).status).toBe(200)
    // Both interviews are theirs when they accept.
    const accepted = await accept(firstLink)
    const mine = await call('GET', '/api/interviews', undefined, accepted.body.data.token)
    expect(mine.body.data.items).toHaveLength(2)
  })

  it('boundaries: with 25 invitations already pending, scheduling a newcomer is refused and no interview is created', async () => {
    for (let i = 0; i < 25; i++) await invite(uniqueEmail(`full${i}`))
    const res = await schedule(uniqueEmail('one-too-many'))
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/25 pending invitations/)
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(companyId).first<{ n: number }>()
    expect(n!.n).toBe(0)
  })

  it('invalid input: a round that is not this company\'s is refused before anyone is invited', async () => {
    // The invitation is made before the interview is written, so everything that
    // can refuse the interview has to be checked first — or a newcomer is invited
    // to an interview that was never created.
    const other = await seedCompanyAndRecruiter(env.DB)
    const foreignRound = (await createInterviewType(env.DB, other.companyId, { name: 'Theirs', duration_minutes: 30, required: false, position: 0 })).id
    for (const interview_type_id of ['no-such-round', foreignRound]) {
      const email = uniqueEmail(`round-${interview_type_id.slice(0, 4)}`)
      const res = await call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, interviewer_email: email, interview_type_id, scheduled_at: '2030-06-01T10:00:00.000Z', timezone: 'UTC' })
      expect(res.status, interview_type_id).toBe(422)
      expect(res.body.details?.fieldErrors.interview_type_id?.[0], interview_type_id).toBeTruthy()
      expect(await invitesQueuedFor(email), interview_type_id).toHaveLength(0)
    }
    expect(await pending()).toEqual([])
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(companyId).first<{ n: number }>()
    expect(n!.n).toBe(0)
  })

  it('positive variants: a team member is assigned directly and gets the interview email, with no invitation', async () => {
    const memberId = await seedUser(env.DB, companyId, 'interviewer')
    const member = (await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(memberId).first<{ email: string }>())!.email
    const res = await schedule(member)
    expect(res.status).toBe(201)
    expect(res.body.data.interviewer_id).toBe(memberId)
    expect(await magicLinksFor(member)).toBe(1)
    expect(await pending()).toEqual([])
  })

  it('error contract: an address with an account in another company is refused and no interview is created', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const elsewhere = (await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(other.recruiterId).first<{ email: string }>())!.email
    const res = await schedule(elsewhere)
    expect(res.status).toBe(422)
    expect(res.body.details?.fieldErrors.interviewer_email?.[0]).toMatch(/another company/)
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(companyId).first<{ n: number }>()
    expect(n!.n).toBe(0)
    expect(await pending()).toEqual([])
  })
})
