import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { hash } from 'bcryptjs'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { createFeedback } from '../../../src/db/queries/interviews'
import { hashToken } from '../../../src/middleware/auth'
import { renderTemplate } from '../../../src/services/email/templates'
import type { Env } from '../../../src/types/bindings'
import type { Role } from '../../../src/types/auth'
import type { TemplateData } from '../../../src/types/email'
import { racing } from '../../setup/racing'
import {
  seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, insertInterview, insertQueuedEmail, insertInvitation,
  insertAuditEntry, signTestToken, authHeader, testId,
} from '../../setup/factories'

/**
 * SYN-166. `POST /api/team/members/:id/remove`: an admin removes a member in one batch, every statement
 * under one condition (the member is active, of the role read, not the caller; the caller is an active admin).
 */
const PASSWORD = 'removal test pass 123'
const CONFLICT = 'This member was changed by someone else. Reload the page and try again.'
const GONE = 'Your session has ended. Sign in again.'
const REMOVED_ACCOUNT = 'This account was removed from its company. Ask an admin of your company to bring it back.'
const SKIPPED = 'The interviewer was removed from the team — not sent'
let passwordHash: string
beforeAll(async () => { passwordHash = await hash(PASSWORD, 4) })

let companyId: string, recruiterId: string, adminId: string, adminB: string, member: string, memberEmail: string
let admin: string, tokenB: string, recruiter: string
let jobId: string, candidateId: string
let fetchSpy: ReturnType<typeof vi.spyOn>

const tokenFor = (sub: string, role: Role, company = companyId) => signTestToken(env.JWT_SECRET, { sub, company_id: company, role })
const addr = (name: string) => `${name}.${testId('a')}@example.com`

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  adminId = await seedUser(env.DB, companyId, 'admin', { name: 'Ada Admin' })
  adminB = await seedUser(env.DB, companyId, 'admin', { name: 'Bea Admin' })
  memberEmail = addr('ivy')
  member = await seedUser(env.DB, companyId, 'interviewer', { name: 'Ivy Interviewer', email: memberEmail, passwordHash })
  admin = await tokenFor(adminId, 'admin')
  tokenB = await tokenFor(adminB, 'admin')
  recruiter = await tokenFor(recruiterId, 'recruiter')
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Staff Engineer' }))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId, 'Carla Candidate')
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})
afterEach(() => fetchSpy.mockRestore())

type Json = { success: boolean; data: any; error?: string }
async function call(method: string, path: string, body?: unknown, t: string | null = admin, over: Partial<Env> = {}, cookie?: string) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: {
        ...(t ? authHeader(t) : {}),
        ...(cookie ? { Cookie: `synthire_refresh=${cookie}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...env, ...over } as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json, cookie: res.headers.get('Set-Cookie') }
}

const remove = (id: string, t: string | null = admin, over: Partial<Env> = {}) => call('POST', `/api/team/members/${id}/remove`, undefined, t, over)
const change = (id: string, role: Role, t: string = tokenB, over: Partial<Env> = {}) => call('PATCH', `/api/team/members/${id}`, { role }, t, over)
const login = (email: string, over: Partial<Env> = {}) => call('POST', '/api/auth/login', { email, password: PASSWORD }, null, over)
const refresh = (cookie: string, over: Partial<Env> = {}) => call('POST', '/api/auth/refresh', undefined, null, over, cookie)
const cookieOf = (res: { cookie: string | null }) => /synthire_refresh=([^;]+)/.exec(res.cookie ?? '')![1]
/** A real session of the member: a sign-in, so its refresh token row is the one the route writes. */
const signIn = async (email = memberEmail) => {
  const res = await login(email)
  expect(res.status).toBe(200)
  return cookieOf(res)
}

const one = <T>(sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds).first<T>()
const count = async (sql: string, ...binds: unknown[]) => (await one<{ n: number }>(sql, ...binds))!.n
const userRow = (id: string) => one<{ status: string; removed_at: string | null; role: string; name: string }>('SELECT status, removed_at, role, name FROM users WHERE id = ?', id)
const liveTokens = (userId: string) => count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL', userId)
const auditRows = (action: string, co = companyId) =>
  env.DB.prepare('SELECT actor_id, target_type, target_id, detail FROM audit_log WHERE company_id = ? AND action = ?').bind(co, action).all().then((r) => r.results)
const teamMails = () =>
  env.DB.prepare("SELECT recipient_email, status, last_error, template_data FROM email_queue WHERE company_id = ? AND email_type = 'team_change'").bind(companyId)
    .all<{ recipient_email: string; status: string; last_error: string | null; template_data: string }>().then((r) => r.results)
const activeAdmins = () => count("SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND role = 'admin' AND status = 'active'", companyId)
const emailRow = (id: string) => one<{ status: string; last_error: string | null }>('SELECT status, last_error FROM email_queue WHERE id = ?', id)
const interviewOf = (ids: Partial<{ interviewerId: string; candidateId: string }> = {}, over: Parameters<typeof insertInterview>[2] = {}) =>
  insertInterview(env.DB, { companyId, jobId, candidateId: ids.candidateId ?? candidateId, interviewerId: ids.interviewerId ?? member }, over)
const queued = (to: string, type: string, data: Record<string, unknown> | string, co: string | null = companyId) =>
  insertQueuedEmail(env.DB, { recipient_email: to, email_type: type, template_data: typeof data === 'string' ? data : JSON.stringify(data), company_id: co, scheduled_for: '2030-01-01T00:00:00.000Z' })

/** Every row a removal writes, for a company: what a refused removal must leave as it was. */
async function snapshot(co = companyId) {
  const rows = (sql: string) => env.DB.prepare(sql).bind(co).all().then((r) => r.results)
  return {
    users: await rows('SELECT * FROM users WHERE company_id = ? ORDER BY id'),
    refreshTokens: await rows('SELECT t.* FROM refresh_tokens t JOIN users u ON u.id = t.user_id WHERE u.company_id = ? ORDER BY t.id'),
    interviews: await rows('SELECT * FROM interviews WHERE company_id = ? ORDER BY id'),
    invitations: await rows('SELECT * FROM invitations WHERE company_id = ? ORDER BY id'),
    emails: await rows('SELECT * FROM email_queue WHERE company_id = ? ORDER BY id'),
    audit: await rows('SELECT * FROM audit_log WHERE company_id = ? ORDER BY id'),
    passwordResets: await rows('SELECT p.* FROM password_resets p JOIN users u ON u.id = p.user_id WHERE u.company_id = ? ORDER BY p.id'),
    emailChanges: await rows('SELECT e.* FROM email_changes e JOIN users u ON u.id = e.user_id WHERE u.company_id = ? ORDER BY e.id'),
  }
}
/** Something of each kind the removal touches, so that "nothing changed" means something. */
async function seedEverything() {
  await signIn()
  const interview = await interviewOf()
  await queued(memberEmail, 'interview_reminder', { interviewId: interview, scheduledAt: '2030-01-01T10:00:00.000Z' })
  expect((await call('POST', '/api/auth/forgot-password', { email: memberEmail }, null)).status).toBe(200)
  expect((await call('POST', '/api/team/invitations', { email: addr('byb'), role: 'admin' }, tokenB)).status).toBe(201)
}
/** A refusal: the status, the error shape and message, and not one row written. */
async function refused(run: () => Promise<{ status: number; body: Json }>, status: number, message: RegExp) {
  const before = await snapshot()
  const res = await run()
  expect(res.status).toBe(status)
  expect(res.body).toMatchObject({ success: false, data: null, error: expect.any(String) })
  expect(res.body.error).toMatch(message)
  expect(await snapshot()).toEqual(before)
}

// TESTING.md §3, for the route: happy = the first test; variants = the three roles; boundaries = a member with nothing to undo
// (and the counts of the happy test); invalid input = an id of no member (404) — the route has no body to be malformed;
// empty = the same boundary test; error contract = the 409/404/403/401 tests, each with the snapshot unchanged.
describe('POST /api/team/members/:id/remove', () => {
  it('happy: the member is removed, every refresh token is revoked, and the answer counts what changed', async () => {
    const first = await signIn()
    expect((await refresh(first)).status).toBe(200) // the first row is now replaced, the second live
    await signIn()
    await interviewOf()
    await interviewOf()
    expect(await liveTokens(member)).toBe(2)

    const res = await remove(member)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ id: member, status: 'removed', unassigned_interviews: 2, withdrawn_invitations: 0 })
    const row = await userRow(member)
    expect(row).toMatchObject({ status: 'removed', role: 'interviewer' })
    expect(Date.parse(row!.removed_at!)).not.toBeNaN()
    const tokens = (await env.DB.prepare('SELECT revoked_at, replaced_by FROM refresh_tokens WHERE user_id = ?').bind(member).all<{ revoked_at: number | null; replaced_by: string | null }>()).results
    expect(tokens).toHaveLength(3)
    for (const t of tokens) expect(t).toEqual({ revoked_at: expect.any(Number), replaced_by: null })
    expect(await auditRows('member_removed')).toEqual([{ actor_id: adminId, target_type: 'user', target_id: member, detail: null }])
  })

  it('the removed member cannot sign in or renew, and the row, the name on old feedback and the audit feed stay', async () => {
    const session = await signIn()
    const done = await interviewOf()
    await createFeedback(env.DB, { interview_id: done, interviewer_id: member, technical_score: 4, communication_score: 4, problem_solving_score: 4, culture_score: 4, recommendation: 'yes' })
    await insertAuditEntry(env.DB, { companyId, action: 'feedback_submitted', actorId: member, candidateId, jobId, targetType: 'candidate', targetId: candidateId })
    expect((await remove(member)).status).toBe(200)

    const signin = await login(memberEmail)
    expect(signin.status).toBe(403)
    expect(signin.body.error).toBe(REMOVED_ACCOUNT)
    expect(signin.cookie).toBeNull()
    const renew = await refresh(session)
    expect(renew.status).toBe(401)
    expect(renew.cookie).toBeNull()
    expect(await liveTokens(member)).toBe(0)

    expect(await userRow(member)).toMatchObject({ name: 'Ivy Interviewer', status: 'removed' })
    const interview = await call('GET', `/api/interviews/${done}`)
    expect(interview.body.data).toMatchObject({ status: 'completed', interviewer_id: member, interviewer_name: 'Ivy Interviewer' })
    expect((await call('GET', `/api/interviews/${done}/feedback`)).body.data).toMatchObject({ interviewer_id: member, recommendation: 'yes' })
    const log = (await call('GET', '/api/audit-log')).body.data.items as { action: string; actorName: string | null; targetName: string | null }[]
    expect(log.find((r) => r.action === 'feedback_submitted')).toMatchObject({ actorName: 'Ivy Interviewer' })
    expect(log.find((r) => r.action === 'member_removed')).toMatchObject({ actorName: 'Ada Admin', targetName: 'Ivy Interviewer' })
  })

  it('C13: their scheduled interviews lose the interviewer; completed and cancelled ones keep it', async () => {
    const scheduled = [await interviewOf(), await interviewOf()]
    const completed = await interviewOf({}, { status: 'completed' })
    const cancelled = await interviewOf({}, { status: 'cancelled' })
    const someoneElses = await interviewOf({ interviewerId: recruiterId })
    const res = await remove(member)
    expect(res.body.data.unassigned_interviews).toBe(2)
    const who = (id: string) => one<{ interviewer_id: string | null; interviewer_email: string | null }>('SELECT interviewer_id, interviewer_email FROM interviews WHERE id = ?', id)
    for (const id of scheduled) expect(await who(id), id).toEqual({ interviewer_id: null, interviewer_email: null })
    expect((await who(completed))!.interviewer_id).toBe(member)
    expect((await who(cancelled))!.interviewer_id).toBe(member)
    expect((await who(someoneElses))!.interviewer_id).toBe(recruiterId)
    expect((await call('GET', `/api/interviews/${scheduled[0]}`)).body.data).toMatchObject({ interviewer_id: null, interviewer_name: null, status: 'scheduled' })
  })

  it('C13: the unsent link and reminder to them for those interviews are skipped; the candidate\'s emails and time are untouched', async () => {
    const candidateEmail = addr('carla')
    const interview = await interviewOf()
    const facts = { interviewId: interview, scheduledAt: '2030-01-01T10:00:00.000Z' }
    const link = await queued(memberEmail, 'magic_link', facts)
    const reminder = await queued(memberEmail, 'interview_reminder', facts)
    const invitation = await queued(candidateEmail, 'interview_scheduled', facts)
    const candidateReminder = await queued(candidateEmail, 'interview_reminder', facts)
    // Queued before migration 0015 (2026-11-30): no company, and a reminder waits until a day before its interview.
    const older = await queued(memberEmail, 'interview_reminder', facts, null)
    // A row whose data is not JSON does not make the batch fail, and is left alone.
    const broken = await queued(memberEmail, 'interview_reminder', '{not json')
    // An interview of theirs that is over: its emails are not the removal's business.
    const past = await queued(memberEmail, 'feedback_reminder', { interviewId: await interviewOf({}, { status: 'completed' }) })

    expect((await remove(member)).status).toBe(200)
    for (const id of [link, reminder, older]) expect(await emailRow(id), id).toEqual({ status: 'skipped', last_error: SKIPPED })
    for (const id of [invitation, candidateReminder, broken, past]) expect(await emailRow(id), id).toEqual({ status: 'pending', last_error: null })
    expect(await one('SELECT scheduled_at, status FROM interviews WHERE id = ?', interview)).toEqual({ scheduled_at: '2030-01-01T10:00:00.000Z', status: 'scheduled' })
  })

  it('a candidate with the same address as the removed member still gets the email of an interview someone else runs', async () => {
    const twin = await insertCandidate(env.DB, companyId, jobId, 'Ivy As Candidate')
    await env.DB.prepare('UPDATE candidates SET email = ? WHERE id = ?').bind(memberEmail, twin).run()
    const theirs = await interviewOf({ candidateId: twin, interviewerId: recruiterId })
    const invitation = await queued(memberEmail, 'interview_scheduled', { interviewId: theirs, scheduledAt: '2030-01-01T10:00:00.000Z' })
    expect((await remove(member)).status).toBe(200)
    expect(await emailRow(invitation)).toEqual({ status: 'pending', last_error: null })
  })

  it('P2: their pending recruiter and admin invitations are withdrawn with their unsent emails; their interviewer invitations stay', async () => {
    const [r, a, i, other] = [addr('wr'), addr('wa'), addr('wi'), addr('wo')]
    for (const [email, role] of [[r, 'recruiter'], [a, 'admin'], [i, 'interviewer']] as const) {
      expect((await call('POST', '/api/team/invitations', { email, role }, tokenB)).status).toBe(201)
    }
    expect((await call('POST', '/api/team/invitations', { email: other, role: 'admin' })).status).toBe(201) // Ada's: not touched

    const res = await remove(adminB)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ id: adminB, status: 'removed', unassigned_interviews: 0, withdrawn_invitations: 2 })
    const pending = (await env.DB.prepare('SELECT email FROM invitations WHERE company_id = ? AND revoked_at IS NULL AND accepted_at IS NULL ORDER BY email').bind(companyId).all<{ email: string }>()).results
    expect(pending.map((x) => x.email)).toEqual([i, other].sort())
    const unsent = (await env.DB.prepare("SELECT recipient_email FROM email_queue WHERE company_id = ? AND email_type = 'team_invite' AND status = 'pending' ORDER BY recipient_email").bind(companyId).all<{ recipient_email: string }>()).results
    expect(unsent.map((x) => x.recipient_email)).toEqual([i, other].sort())
    const withdrawn = (await auditRows('invitation_withdrawn')) as { actor_id: string; detail: string }[]
    expect(withdrawn.map((x) => JSON.parse(x.detail).email).sort()).toEqual([r, a].sort())
    expect(withdrawn.every((x) => x.actor_id === adminId)).toBe(true)
  })

  it('a reset link and an address-change link they hold stop working, and the unsent emails for them are gone', async () => {
    const newAddress = addr('moved')
    expect((await call('POST', '/api/auth/forgot-password', { email: memberEmail }, null)).status).toBe(200)
    expect((await call('POST', '/api/auth/email-change', { email: newAddress, password: PASSWORD }, await tokenFor(member, 'interviewer'))).status).toBe(200)
    // Someone else's reset is not theirs.
    const otherEmail = addr('rec')
    await seedUser(env.DB, companyId, 'recruiter', { email: otherEmail })
    expect((await call('POST', '/api/auth/forgot-password', { email: otherEmail }, null)).status).toBe(200)
    const dataOf = async (type: string, to: string) =>
      JSON.parse((await one<{ template_data: string }>("SELECT template_data FROM email_queue WHERE email_type = ? AND recipient_email = ? AND status = 'pending'", type, to))!.template_data)
    const resetToken = (await dataOf('password_reset', memberEmail)).resetUrl.split('/reset-password/')[1]
    const confirmToken = (await dataOf('email_change', newAddress)).confirmUrl.split('/confirm-email/')[1]

    expect((await remove(member)).status).toBe(200)
    expect(await count('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ?', member)).toBe(0)
    expect(await count('SELECT COUNT(*) AS n FROM email_changes WHERE user_id = ?', member)).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM email_queue WHERE email_type IN ('password_reset', 'email_change') AND recipient_email IN (?, ?)", memberEmail, newAddress)).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM email_queue WHERE email_type = 'password_reset' AND recipient_email = ? AND status = 'pending'", otherEmail)).toBe(1)
    expect((await call('POST', '/api/auth/reset-password/check', { token: resetToken }, null)).status).toBe(404)
    expect((await call('POST', '/api/auth/email-change/confirm', { token: confirmToken }, null)).status).toBe(404)
    expect((await userRow(member))!.status).toBe('removed')
  })

  it('variants: removing an interviewer, a recruiter and a second admin', async () => {
    for (const role of ['interviewer', 'recruiter', 'admin'] as Role[]) {
      const id = await seedUser(env.DB, companyId, role)
      const res = await remove(id)
      expect(res.status, role).toBe(200)
      expect(res.body.data).toMatchObject({ id, status: 'removed' })
      expect(await userRow(id), role).toMatchObject({ status: 'removed', role })
    }
    expect(await auditRows('member_removed')).toHaveLength(3)
    expect((await userRow(adminId))!.status).toBe('active')
  })

  it('boundaries: a member with no interview, no invitation and no session', async () => {
    const res = await remove(recruiterId)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ id: recruiterId, status: 'removed', unassigned_interviews: 0, withdrawn_invitations: 0 })
    expect((await userRow(recruiterId))!.status).toBe('removed')
    expect(await auditRows('member_removed')).toHaveLength(1)
    expect((await teamMails()).map((m) => m.recipient_email)).toEqual([`${recruiterId}@test.local`])
  })

  it('error: self is 409; already removed is 409; another company\'s id and an unknown id are 404; nothing changes', async () => {
    await seedEverything()
    await refused(() => remove(adminId), 409, /^You cannot remove yourself\. Ask another admin\.$/)
    const gone = await seedUser(env.DB, companyId, 'recruiter', { status: 'removed' })
    await refused(() => remove(gone), 409, /^This person is already removed\.$/)
    const foreign = await seedCompanyAndRecruiter(env.DB)
    await refused(() => remove(foreign.recruiterId), 404, /^Member not found$/)
    expect((await userRow(foreign.recruiterId))!.status).toBe('active')
    await refused(() => remove(testId('nobody')), 404, /^Member not found$/)
  })

  it('error: a recruiter and an interviewer are 403; P1: a stale admin token is 403', async () => {
    await seedEverything()
    const interviewer = await tokenFor(await seedUser(env.DB, companyId, 'interviewer'), 'interviewer')
    await refused(() => remove(member, recruiter), 403, /Forbidden/)
    await refused(() => remove(member, interviewer), 403, /Forbidden/)
    // The token says admin; the row says recruiter: the row decides.
    await refused(async () => remove(member, await tokenFor(recruiterId, 'admin')), 403, /Forbidden/)
    await refused(() => remove(member, null), 401, /Missing authorization token/)
    // A removed admin's token, still valid for 15 minutes: the row decides here too.
    const goneAdmin = await seedUser(env.DB, companyId, 'admin', { status: 'removed' })
    await refused(async () => remove(member, await tokenFor(goneAdmin, 'admin')), 401, new RegExp(`^${GONE}$`))
  })

  it('two admins remove each other at the same moment: one is 200, the other is refused, one active admin is left (Review Focus 2)', async () => {
    // Promise.all may still run the two one after the other, so the loser is 409 or 401; the racing() test below pins the 409.
    const [a, b] = await Promise.all([remove(adminB, admin), remove(adminId, tokenB)])
    expect([a, b].filter((x) => x.status === 200)).toHaveLength(1)
    const loser = a.status === 200 ? b : a
    // Refused by the batch (409), or already at the router's floor when the other removal had landed (401).
    expect([[409, CONFLICT], [401, GONE]]).toContainEqual([loser.status, loser.body.error])
    expect(await activeAdmins()).toBe(1)
    expect(await auditRows('member_removed')).toHaveLength(1)
    expect(await teamMails()).toHaveLength(1)
  })

  it('an admin removed between the read and the write of their own removal of another is 409, and that removal writes nothing', async () => {
    await seedEverything()
    const res = await remove(adminB, admin, racing(async () => { expect((await remove(adminId, tokenB)).status).toBe(200) }))
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false, error: CONFLICT })
    expect((await userRow(adminB))!.status).toBe('active')
    expect(await activeAdmins()).toBe(1)
    expect(await auditRows('member_removed')).toEqual([{ actor_id: adminB, target_type: 'user', target_id: adminId, detail: null }])
    expect(await count("SELECT COUNT(*) AS n FROM invitations WHERE company_id = ? AND invited_by = ? AND revoked_at IS NULL", companyId, adminB)).toBe(1)
  })

  it('a removal and a role change of the same member at the same moment: one wins, and the audit log has that one row only', async () => {
    // The role change lands between the removal's read and its write: the removal is refused.
    const lost = await remove(member, admin, racing(async () => { expect((await change(member, 'recruiter')).status).toBe(200) }))
    expect(lost.status).toBe(409)
    expect(lost.body.error).toBe(CONFLICT)
    expect(await userRow(member)).toMatchObject({ status: 'active', role: 'recruiter' })
    expect(await auditRows('role_changed')).toHaveLength(1)
    expect(await auditRows('member_removed')).toEqual([])

    // The other way round: the removal lands between the role change's read and its write.
    const other = await seedUser(env.DB, companyId, 'interviewer')
    const refusedChange = await change(other, 'recruiter', tokenB, racing(async () => { expect((await remove(other)).status).toBe(200) }))
    expect(refusedChange.status).toBe(409)
    expect(await userRow(other)).toMatchObject({ status: 'removed', role: 'interviewer' })
    expect((await auditRows('role_changed')).filter((r) => (r as { target_id: string }).target_id === other)).toEqual([])
    expect((await auditRows('member_removed')).map((r) => (r as { target_id: string }).target_id)).toEqual([other])
  })

  it('a member whose address changes between the read and the write is not removed: 409, nothing written', async () => {
    await seedEverything()
    const moved = addr('moved')
    expect((await call('POST', '/api/auth/email-change', { email: moved, password: PASSWORD }, await tokenFor(member, 'interviewer'))).status).toBe(200)
    const link = JSON.parse((await one<{ template_data: string }>("SELECT template_data FROM email_queue WHERE email_type = 'email_change' AND recipient_email = ?", moved))!.template_data)
    let before: Awaited<ReturnType<typeof snapshot>> | undefined
    const res = await remove(member, admin, racing(async () => {
      expect((await call('POST', '/api/auth/email-change/confirm', { token: link.confirmUrl.split('/confirm-email/')[1] }, null)).status).toBe(200)
      before = await snapshot()
    }))
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false, error: CONFLICT })
    expect(await snapshot()).toEqual(before)
    expect(await userRow(member)).toMatchObject({ status: 'active' })
  })

  it('a failure in the middle of the batch changes nothing', async () => {
    await seedEverything()
    const before = await snapshot()
    // The statements before it run and are rolled back; the one that revokes the sessions fails.
    await env.DB.prepare("CREATE TRIGGER fail_disarm BEFORE UPDATE ON refresh_tokens BEGIN SELECT RAISE(ABORT, 'simulated failure'); END").run()
    try {
      const res = await remove(member)
      expect(res.status).toBe(500)
      expect(JSON.stringify(res.body)).not.toMatch(/simulated failure|SQLITE|D1_/)
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_disarm').run()
    }
    expect(await snapshot()).toEqual(before)
    expect((await remove(member)).status).toBe(200)
  })

  it('another company\'s interviews, invitations and emails are untouched', async () => {
    await seedEverything()
    const foreign = await seedCompanyAndRecruiter(env.DB)
    const foreignJob = (await createJob(env.DB, makeJobData(foreign.companyId, foreign.recruiterId))).id
    const foreignCandidate = await insertCandidate(env.DB, foreign.companyId, foreignJob)
    // Rows of another company that name the member (possible on rows from before SYN-071): not this removal's.
    const foreignInterview = await insertInterview(env.DB, { companyId: foreign.companyId, jobId: foreignJob, candidateId: foreignCandidate, interviewerId: member })
    await queued(memberEmail, 'interview_reminder', { interviewId: foreignInterview, scheduledAt: '2030-01-01T10:00:00.000Z' }, foreign.companyId)
    const invitation = await insertInvitation(env.DB, foreign.companyId, member)
    await env.DB.prepare("UPDATE invitations SET role = 'admin' WHERE id = ?").bind(invitation).run()
    await queued(addr('foreign'), 'team_invite', { invitationId: invitation }, foreign.companyId)
    const before = await snapshot(foreign.companyId)
    expect((await remove(member)).status).toBe(200)
    expect(await snapshot(foreign.companyId)).toEqual(before)
  })

  it('P10: the removed member gets one team_change email that says who removed them; it is pending, not skipped, and names no candidate, job or interview', async () => {
    const interview = await interviewOf()
    await queued(memberEmail, 'interview_reminder', { interviewId: interview, scheduledAt: '2030-01-01T10:00:00.000Z' })
    expect((await remove(member)).status).toBe(200)
    const mails = await teamMails()
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({ recipient_email: memberEmail, status: 'pending', last_error: null })
    const data = JSON.parse(mails[0].template_data)
    const company = (await one<{ name: string }>('SELECT name FROM companies WHERE id = ?', companyId))!.name
    expect(data).toEqual({ change: 'removed', name: 'Ivy Interviewer', companyName: company, actorName: 'Ada Admin' })
    const { subject, html } = renderTemplate('team_change', data as TemplateData)
    expect(subject).toContain(company)
    expect(html).toContain(`Your account at ${company} on Synthire was removed by Ada Admin. You can no longer sign in. If this is a mistake, speak to an admin of your company.`)
    for (const secret of ['Carla Candidate', 'Staff Engineer', interview]) expect(html, secret).not.toContain(secret)
    expect(html).not.toMatch(/href=|https?:\/\//i)
  })

  it('P10: a refused removal and the losing one of two at the same moment queue no email', async () => {
    const self = await remove(adminId)
    expect([self.status, self.body.error]).toEqual([409, 'You cannot remove yourself. Ask another admin.'])
    const byRecruiter = await remove(member, recruiter)
    expect([byRecruiter.status, byRecruiter.body.error]).toEqual([403, 'Forbidden: insufficient permissions'])
    const again = await remove(await seedUser(env.DB, companyId, 'recruiter', { status: 'removed' }))
    expect([again.status, again.body.error]).toEqual([409, 'This person is already removed.'])
    expect(await teamMails()).toEqual([])
    const [a, b] = await Promise.all([remove(member, admin), remove(member, tokenB)])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(await teamMails()).toHaveLength(1)
    expect(await auditRows('member_removed')).toHaveLength(1)
  })
})

// TESTING.md §3: happy = a removal that lands between a refresh's read and its rotation, and the other way round;
// variants = the same for a sign-in; boundaries, invalid input and empty are N/A (valid requests, only their order differs);
// error contract = the 401/403 and no live refresh token.
describe('sessions of a member removed at the same moment', () => {
  it('a refresh that lands just after the removal gets 401 and no new token', async () => {
    const session = await signIn()
    const res = await refresh(session, racing(async () => { expect((await remove(member)).status).toBe(200) }))
    expect(res.status).toBe(401)
    expect(res.body.error).toBe('Invalid or expired refresh token')
    expect(res.cookie).toBeNull()
    expect(await count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ?', member)).toBe(1)
    expect(await liveTokens(member)).toBe(0)
  })

  it('a refresh whose rotation lands just before the removal leaves no live refresh token after it', async () => {
    const session = await signIn()
    let renewed = ''
    const res = await remove(member, admin, racing(async () => {
      const r = await refresh(session)
      expect(r.status).toBe(200)
      renewed = cookieOf(r)
    }))
    expect(res.status).toBe(200)
    expect(await count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ?', member)).toBe(2)
    expect(await liveTokens(member)).toBe(0)
    expect((await refresh(renewed)).status).toBe(401)
  })

  it('a sign-in after the removal is 403 with the reason and starts no session', async () => {
    expect((await remove(member)).status).toBe(200)
    const res = await login(memberEmail)
    expect(res.status).toBe(403)
    expect(res.body.error).toBe(REMOVED_ACCOUNT)
    expect(res.cookie).toBeNull()
    expect(await count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ?', member)).toBe(0)
  })

  it('a sign-in that read the member before the removal and starts its session after it is 403 and leaves no session', async () => {
    // The removal lands after the password check, just before the session is written: the sign-in
    // clears its attempt counter in KV right before that, so the removal runs there.
    const kv = new Proxy(env.KV_CACHE, {
      get(target, prop) {
        if (prop === 'delete') return async (key: string) => { expect((await remove(member)).status).toBe(200); return target.delete(key) }
        const value = Reflect.get(target, prop)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const res = await login(memberEmail, { KV_CACHE: kv } as Partial<Env>)
    expect(res.status).toBe(403)
    expect(res.body.error).toBe(REMOVED_ACCOUNT)
    expect(res.cookie).toBeNull()
    expect(await count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ?', member)).toBe(0)
    expect((await userRow(member))!.status).toBe('removed')
  })
})

const restore = (id: string, t: string | null = admin, over: Partial<Env> = {}) => call('POST', `/api/team/members/${id}/restore`, undefined, t, over)

// TESTING.md §3, for the route: happy = the first two tests; variants = a restored member of each role is covered by the role
// kept (P9) in the first; boundaries = the stale-link test (links written just after the removal); invalid input = an id of
// no member (404), the route has no body; empty = a member with nothing to undo is the first test; error contract = the
// refusal, race and invitation tests.
describe('POST /api/team/members/:id/restore', () => {
  it('happy: the member is active again, signs in with the old password and has the role they had (P9)', async () => {
    const before = await userRow(member)
    expect((await remove(member)).status).toBe(200)
    expect((await login(memberEmail)).status).toBe(403)

    const res = await restore(member)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ id: member, status: 'active', role: 'interviewer' })
    expect(await userRow(member)).toEqual({ ...before, status: 'active', removed_at: null })
    const again = await login(memberEmail)
    expect(again.status).toBe(200)
    expect(again.body.data.user).toMatchObject({ id: member, role: 'interviewer', name: 'Ivy Interviewer' })
    expect(await auditRows('member_restored')).toEqual([{ actor_id: adminId, target_type: 'user', target_id: member, detail: null }])
  })

  it('their former interviews stay unassigned, and no refresh token of before works again', async () => {
    const session = await signIn()
    const interview = await interviewOf()
    expect((await remove(member)).status).toBe(200)
    expect((await restore(member)).status).toBe(200)
    expect(await one('SELECT interviewer_id FROM interviews WHERE id = ?', interview)).toEqual({ interviewer_id: null })
    expect(await liveTokens(member)).toBe(0)
    const renew = await refresh(session)
    expect(renew.status).toBe(401)
    expect(renew.cookie).toBeNull()
  })

  it('a reset link and an address-change link written just after the removal do not work after the restore, and their rows and unsent emails are gone', async () => {
    expect((await remove(member)).status).toBe(200)
    // What a request that read the member as active just before the removal writes just after it.
    const [resetToken, confirmToken] = ['reset-token-' + testId('t'), 'confirm-token-' + testId('t')]
    const future = new Date(Date.now() + 3_600_000).toISOString()
    const newAddress = addr('moved')
    await env.DB.prepare('INSERT INTO password_resets (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .bind(testId('pr'), member, await hashToken(resetToken), new Date().toISOString(), future).run()
    await env.DB.prepare('INSERT INTO email_changes (id, user_id, new_email, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(testId('ec'), member, newAddress, await hashToken(confirmToken), new Date().toISOString(), future).run()
    await queued(memberEmail, 'password_reset', { resetUrl: `https://x.test/reset-password/${resetToken}` })
    await queued(newAddress, 'email_change', { userId: member, confirmUrl: `https://x.test/confirm-email/${confirmToken}` })

    expect((await restore(member)).status).toBe(200)
    expect(await count('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ?', member)).toBe(0)
    expect(await count('SELECT COUNT(*) AS n FROM email_changes WHERE user_id = ?', member)).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM email_queue WHERE email_type IN ('password_reset', 'email_change') AND recipient_email IN (?, ?)", memberEmail, newAddress)).toBe(0)
    expect((await call('POST', '/api/auth/reset-password/check', { token: resetToken }, null)).status).toBe(404)
    expect((await call('POST', '/api/auth/email-change/confirm', { token: confirmToken }, null)).status).toBe(404)
    expect((await userRow(member))!.status).toBe('active')
  })

  it('error: an active member is 409; another company\'s id and an unknown id are 404; a recruiter, an interviewer and no token are refused; nothing changes', async () => {
    await seedEverything()
    const departed = await seedUser(env.DB, companyId, 'recruiter', { status: 'removed' })
    await refused(() => restore(member), 409, /^This person is on the team already\.$/)
    await refused(() => restore(adminId), 409, /^This person is on the team already\.$/)
    const foreign = await seedCompanyAndRecruiter(env.DB)
    const foreignGone = await seedUser(env.DB, foreign.companyId, 'recruiter', { status: 'removed' })
    await refused(() => restore(foreignGone), 404, /^Member not found$/)
    expect((await userRow(foreignGone))!.status).toBe('removed')
    await refused(() => restore(testId('nobody')), 404, /^Member not found$/)
    const interviewer = await tokenFor(await seedUser(env.DB, companyId, 'interviewer'), 'interviewer')
    await refused(() => restore(departed, recruiter), 403, /Forbidden/)
    await refused(() => restore(departed, interviewer), 403, /Forbidden/)
    await refused(async () => restore(departed, await tokenFor(recruiterId, 'admin')), 403, /Forbidden/)
    await refused(() => restore(departed, null), 401, /Missing authorization token/)
    expect((await userRow(departed))!.status).toBe('removed')
  })

  it('a restore and a second restore at the same moment: one audit row and one email', async () => {
    expect((await remove(member)).status).toBe(200)
    const [a, b] = await Promise.all([restore(member, admin), restore(member, tokenB)])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(await auditRows('member_restored')).toHaveLength(1)
    expect((await teamMails()).filter((m) => JSON.parse(m.template_data).change === 'restored')).toHaveLength(1)

    // Pinned order: the second restore lands between the first one's read and its write.
    const otherEmail = addr('rae')
    const other = await seedUser(env.DB, companyId, 'recruiter', { status: 'removed', email: otherEmail })
    const lost = await restore(other, admin, racing(async () => { expect((await restore(other, tokenB)).status).toBe(200) }))
    expect(lost.status).toBe(409)
    expect(lost.body.error).toBe(CONFLICT)
    expect((await auditRows('member_restored')).filter((r) => (r as { target_id: string }).target_id === other)).toEqual([
      { actor_id: adminB, target_type: 'user', target_id: other, detail: null },
    ])
    expect((await teamMails()).filter((m) => JSON.parse(m.template_data).change === 'restored' && m.recipient_email === otherEmail)).toHaveLength(1)
  })

  it('an admin removed between the read and the write of their own restore of a member: 409, the member stays removed, no restore row', async () => {
    // The member cannot change meanwhile (removed), so the race is the actor: the acting admin is removed by the other one.
    expect((await remove(member)).status).toBe(200)
    const before = await snapshot()
    const res = await restore(member, admin, racing(async () => { expect((await remove(adminId, tokenB)).status).toBe(200) }))
    expect(res.status).toBe(409)
    expect(res.body.error).toBe(CONFLICT)
    expect((await userRow(member))!.status).toBe('removed')
    expect((await snapshot()).emails).toHaveLength(before.emails.length + 1) // only the removal of the admin, queued by the other admin
    expect(await auditRows('member_restored')).toEqual([])
  })

  it('P10: the member gets one team_change email that says the account works again, with the sign-in address of FRONTEND_ORIGIN', async () => {
    expect((await remove(member)).status).toBe(200)
    expect((await restore(member)).status).toBe(200)
    const mails = (await teamMails()).filter((m) => JSON.parse(m.template_data).change === 'restored')
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({ recipient_email: memberEmail, status: 'pending', last_error: null })
    const data = JSON.parse(mails[0].template_data)
    const company = (await one<{ name: string }>('SELECT name FROM companies WHERE id = ?', companyId))!.name
    expect(data).toEqual({ change: 'restored', name: 'Ivy Interviewer', companyName: company, actorName: 'Ada Admin', loginUrl: `${env.FRONTEND_ORIGIN}/login` })
    const { subject, html } = renderTemplate('team_change', data as TemplateData)
    expect(subject).toContain(company)
    expect(html).toContain('You can sign in again.')
    // safeHref prints https only: the local origin is http, so it shows as '#'; production's origin prints.
    expect(html).toContain('>Sign in</a>')
    expect(renderTemplate('team_change', { ...data, loginUrl: 'https://app.synthire.io/login' } as TemplateData).html).toContain('href="https://app.synthire.io/login"')
  })

  it('inviting the address works again only as "already on your team" (409)', async () => {
    expect((await remove(member)).status).toBe(200)
    const removedAnswer = await call('POST', '/api/team/invitations', { email: memberEmail, role: 'interviewer' }, tokenB)
    expect(removedAnswer.status).toBe(409)
    expect(removedAnswer.body.error).toMatch(/was removed from your team/)
    expect((await restore(member)).status).toBe(200)
    const res = await call('POST', '/api/team/invitations', { email: memberEmail, role: 'interviewer' }, tokenB)
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/already on your team/i)
    expect(await count('SELECT COUNT(*) AS n FROM invitations WHERE company_id = ? AND email = ?', companyId, memberEmail)).toBe(0)
  })
})
