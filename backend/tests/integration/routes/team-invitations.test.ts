import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { renderTemplate } from '../../../src/services/email/templates'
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
async function call(method: string, path: string, body?: unknown, t: string | null = token) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...(t ? authHeader(t) : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env as unknown as Env, ctx,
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

describe('POST /api/interviews — an interviewer who is not on the team yet (SYN-003)', () => {
  let jobId: string
  let candidateId: string
  beforeEach(async () => {
    jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Data Engineer' }))).id
    candidateId = await insertCandidate(env.DB, companyId, jobId, 'Dana Cho')
  })
  const schedule = (interviewer_email: string) =>
    call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, interviewer_email, scheduled_at: '2030-06-01T10:00:00.000Z', timezone: 'UTC' })
  const magicLinksFor = async (email: string) =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ? AND email_type = 'magic_link'").bind(email).first<{ n: number }>())!.n

  it('happy path: they are invited to join — not sent a link that needs a login they do not have', async () => {
    const email = uniqueEmail('newcomer')
    const res = await schedule(email)
    expect(res.status).toBe(201)
    expect(await pending()).toMatchObject([{ email }])
    expect(await invitesQueuedFor(email)).toHaveLength(1)
    expect(await magicLinksFor(email)).toBe(0)

    // Accepting gives them the interview that was waiting.
    const [{ token: inviteToken }] = await invitesQueuedFor(email)
    const accepted = await accept(inviteToken)
    const mine = await call('GET', '/api/interviews', undefined, accepted.body.data.token)
    expect(mine.body.data.items.map((i: { id: string }) => i.id)).toEqual([res.body.data.id])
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
