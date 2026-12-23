import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { renderTemplate } from '../../../src/services/email/templates'
import { hashToken } from '../../../src/middleware/auth'
import { invitableRoles } from '../../../src/middleware/authorize'
import { revokeInvitationStatement, upsertInvitationStatement } from '../../../src/db/queries/invitations'
import { permissionsOf } from '../../../src/middleware/permissions'
import type { Env } from '../../../src/types/bindings'
import type { Role } from '../../../src/types/auth'
import type { TemplateData } from '../../../src/types/email'
import { racing } from '../../setup/racing'
import { seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, insertInterview, signTestToken, authHeader, testId, insertInvitation } from '../../setup/factories'

/**
 * SYN-166. An admin invites with a role; a recruiter still invites interviewers only.
 * The team router decides from the caller's stored row, never from the token's role.
 */
let companyId: string
let recruiterId: string
let adminId: string
let recruiter: string
let admin: string
let fetchSpy: ReturnType<typeof vi.spyOn>

const tokenFor = (sub: string, role: Role, company = companyId) => signTestToken(env.JWT_SECRET, { sub, company_id: company, role })

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  adminId = await seedUser(env.DB, companyId, 'admin', { name: 'Ada Admin' })
  recruiter = await tokenFor(recruiterId, 'recruiter')
  admin = await tokenFor(adminId, 'admin')
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})
afterEach(() => fetchSpy.mockRestore())

type Json = { success: boolean; data: any; error?: string; details?: unknown }
async function call(method: string, path: string, body?: unknown, t: string | null = admin, over: Partial<Env> = {}) {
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
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json }
}

const addr = (name: string) => `${name}.${testId('a')}@example.com`
const invite = (body: Record<string, unknown>, t: string | null = admin) => call('POST', '/api/team/invitations', body, t)
const accept = (inviteToken: string, over: Record<string, unknown> = {}) =>
  call('POST', '/api/auth/accept-invite', { token: inviteToken, name: 'Dana Cho', password: 'correct horse battery', ...over }, null)

async function queued(email: string) {
  const rows = (await env.DB.prepare("SELECT template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'team_invite' ORDER BY rowid").bind(email).all<{ template_data: string }>()).results
  return rows.map((r) => {
    const data = JSON.parse(r.template_data) as { inviteUrl: string; roleName?: string }
    const asSent = { ...data, inviteUrl: data.inviteUrl.replace('http://localhost:3000', 'https://app.example.com') }
    return { data, token: data.inviteUrl.split('/invite/')[1], html: renderTemplate('team_invite', asSent as unknown as TemplateData).html }
  })
}
const rowOf = (email: string) => env.DB.prepare('SELECT * FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, email).first<{ id: string; role: string; token_hash: string; invited_by: string; company_id: string }>()
const auditActions = async (action: string) =>
  (await env.DB.prepare('SELECT detail FROM audit_log WHERE company_id = ? AND action = ?').bind(companyId, action).all<{ detail: string }>()).results.map((r) => JSON.parse(r.detail))

/** What a refused request must leave alone. */
async function snapshot() {
  const n = (sql: string) => env.DB.prepare(sql).bind(companyId).first<{ n: number }>().then((r) => r!.n)
  return {
    invitations: await env.DB.prepare('SELECT * FROM invitations WHERE company_id = ? ORDER BY id').bind(companyId).all().then((r) => r.results),
    emails: await n('SELECT COUNT(*) AS n FROM email_queue WHERE company_id = ?'),
    audit: await n('SELECT COUNT(*) AS n FROM audit_log WHERE company_id = ?'),
  }
}
/** A refusal: the status, the error shape (`{ success: false, error }`, and for a 422 the Zod detail naming the field) and nothing written. */
async function refused(run: () => Promise<{ status: number; body: Json }>, status: number, expected: RegExp | { field: string }) {
  const before = await snapshot()
  const res = await run()
  expect(res.status).toBe(status)
  expect(res.body).toMatchObject({ success: false, error: expect.any(String) })
  if (expected instanceof RegExp) expect(res.body.error).toMatch(expected)
  else {
    expect(res.body.error).toBe('Validation failed')
    expect(Object.keys((res.body.details as { fieldErrors: object }).fieldErrors)).toContain(expected.field)
  }
  expect(await snapshot()).toEqual(before)
}

describe('POST /api/team/invitations — a role', () => {
  it('happy: an admin invites a recruiter; the invitation, the email and the audit row say recruiter', async () => {
    const email = addr('rec')
    const res = await invite({ email, role: 'recruiter' })
    expect(res.status).toBe(201)
    expect(res.body.data).toMatchObject({ email, role: 'recruiter', invited_by_id: adminId })
    expect((await rowOf(email))?.role).toBe('recruiter')
    const mails = await queued(email)
    expect(mails).toHaveLength(1)
    expect(mails[0].data.roleName).toBe('recruiter')
    expect(mails[0].html).toContain('as a recruiter')
    expect(await auditActions('invitation_sent')).toContainEqual({ email, role: 'recruiter' })
  })

  it('variants: an admin invites an admin and an interviewer; no role in the body means interviewer; a recruiter invites an interviewer', async () => {
    const a = addr('adm'), i = addr('int'), d = addr('def'), r = addr('byrec')
    expect((await invite({ email: a, role: 'admin' })).body.data.role).toBe('admin')
    expect((await invite({ email: i, role: 'interviewer' })).body.data.role).toBe('interviewer')
    expect((await invite({ email: d })).body.data.role).toBe('interviewer')
    expect((await invite({ email: r, role: 'interviewer' }, recruiter)).body.data.role).toBe('interviewer')
    expect((await queued(a))[0].html).toContain('as an admin')
    expect((await queued(i))[0].html).toContain('as an interviewer')
  })

  it('variants: an admin who invites an address again with another role replaces the role and the link', async () => {
    const email = addr('again')
    await invite({ email, role: 'recruiter' })
    const first = (await queued(email))[0]
    const id = (await rowOf(email))!.id
    expect((await invite({ email, role: 'admin' })).status).toBe(201)
    const second = (await queued(email)).at(-1)!
    expect(second.token).not.toBe(first.token)
    expect(await rowOf(email)).toMatchObject({ id, role: 'admin' })
    expect((await call('GET', `/api/auth/invitations/${first.token}`, undefined, null)).status).toBe(404)
    expect((await call('GET', `/api/auth/invitations/${second.token}`, undefined, null)).body.data.role).toBe('admin')
  })

  it('boundaries: 25 pending of any role; the 26th is 409 and nothing is queued', async () => {
    const roles: Role[] = ['admin', 'recruiter', 'interviewer']
    for (let i = 0; i < 25; i++) expect((await invite({ email: addr(`p${i}`), role: roles[i % 3] })).status, String(i)).toBe(201)
    const over = addr('p25')
    await refused(() => invite({ email: over, role: 'recruiter' }), 409, /25 pending/)
    expect(await queued(over)).toHaveLength(0)
    // An address already invited can still be sent again at the limit.
    const [{ email }] = (await env.DB.prepare('SELECT email FROM invitations WHERE company_id = ? LIMIT 1').bind(companyId).all<{ email: string }>()).results
    expect((await invite({ email, role: 'admin' })).status).toBe(201)
  })

  it('boundaries: an invitation that expired and was not withdrawn still counts toward the 25 (decision 6)', async () => {
    for (let i = 0; i < 25; i++) expect((await invite({ email: addr(`e${i}`) })).status, String(i)).toBe(201)
    await env.DB.prepare('UPDATE invitations SET expires_at = ? WHERE company_id = ?').bind('2020-01-01T00:00:00.000Z', companyId).run()
    await refused(() => invite({ email: addr('e25') }), 409, /25 pending/)
  })

  it('invalid: role "owner", "Admin", "", 5, ["admin"], null and "hiring_manager" are 422 and nothing is written', async () => {
    for (const role of ['owner', 'Admin', '', 5, ['admin'], null, 'hiring_manager']) {
      await refused(() => invite({ email: addr('bad'), role }), 422, { field: 'role' })
    }
  })

  it('hostile: company_id, invited_by and id in the body change nothing — the invitation is for the caller\'s company', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const email = addr('host')
    const res = await invite({ email, role: 'recruiter', company_id: other.companyId, invited_by: other.recruiterId, id: 'chosen-id' })
    expect(res.status).toBe(201)
    expect(await rowOf(email)).toMatchObject({ company_id: companyId, invited_by: adminId })
    expect((await rowOf(email))!.id).not.toBe('chosen-id')
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM invitations WHERE company_id = ?').bind(other.companyId).first()).toEqual({ n: 0 })
  })

  it('error: a recruiter who asks for recruiter or admin is 403 and nothing is written', async () => {
    for (const role of ['recruiter', 'admin']) {
      await refused(() => invite({ email: addr('nope'), role }, recruiter), 403, /Only an admin can invite a recruiter or an admin\./)
    }
  })

  it('error: a recruiter cannot send an admin\'s recruiter invitation again (403); the link and the role stay', async () => {
    const email = addr('p3')
    await invite({ email, role: 'recruiter' })
    await refused(() => invite({ email }, recruiter), 403, /This address has an invitation as a recruiter from an admin\. Only an admin can send it again\./)
    expect(await queued(email)).toHaveLength(1)
    expect((await rowOf(email))?.role).toBe('recruiter')
  })

  it('error: a recruiter cannot withdraw an admin\'s recruiter invitation (403), and can withdraw an interviewer one', async () => {
    const r = addr('wr'), i = addr('wi')
    await invite({ email: r, role: 'recruiter' })
    await invite({ email: i })
    const recId = (await rowOf(r))!.id
    await refused(() => call('DELETE', `/api/team/invitations/${recId}`, undefined, recruiter), 403, /Only an admin/)
    const intId = (await rowOf(i))!.id
    expect((await call('DELETE', `/api/team/invitations/${intId}`, undefined, recruiter)).status).toBe(200)
    expect((await call('DELETE', `/api/team/invitations/${recId}`, undefined, admin)).status).toBe(200)
  })

  it('error: another company\'s invitation is 404 to withdraw', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherAdmin = await seedUser(env.DB, other.companyId, 'admin')
    const email = addr('foreign')
    const res = await call('POST', '/api/team/invitations', { email, role: 'admin' }, await tokenFor(otherAdmin, 'admin', other.companyId))
    expect(res.status).toBe(201)
    const id = res.body.data.id
    await refused(() => call('DELETE', `/api/team/invitations/${id}`, undefined, admin), 404, /Invitation not found/)
  })

  it('error: the address of a removed member is 409 and says an admin can bring them back', async () => {
    const email = addr('gone')
    await seedUser(env.DB, companyId, 'interviewer', { email, status: 'removed' })
    await refused(() => invite({ email }), 409, new RegExp(`${email} was removed from your team\\. An admin can bring them back\\.`))
  })

  it('error: an active member and an account of another company are 409', async () => {
    const member = addr('mem')
    await seedUser(env.DB, companyId, 'recruiter', { email: member })
    await refused(() => invite({ email: member, role: 'admin' }), 409, /already on your team/)
    const other = await seedCompanyAndRecruiter(env.DB)
    const foreign = addr('abroad')
    await seedUser(env.DB, other.companyId, 'interviewer', { email: foreign })
    await refused(() => invite({ email: foreign, role: 'admin' }), 409, /another company/)
  })

  it('error: 401 without a token; 403 for an interviewer before the validator (no 422)', async () => {
    await refused(() => invite({ email: addr('x') }, null), 401, /Missing authorization token/)
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    await refused(async () => invite({ email: 'not an address', role: 5 }, await tokenFor(interviewerId, 'interviewer')), 403, /Forbidden: insufficient permissions/)
  })

  it('address forms: upper case and spaces around it are one address; a second invitation replaces the first (Review Focus 5)', async () => {
    const email = addr('mixed')
    expect((await invite({ email: `  ${email.toUpperCase()} `, role: 'recruiter' })).body.data.email).toBe(email)
    expect((await invite({ email, role: 'admin' })).status).toBe(201)
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, email).first<{ n: number }>())!.n).toBe(1)
  })

  it('P1: a token that says admin for a user whose row says recruiter cannot invite a recruiter (403)', async () => {
    const forged = await tokenFor(recruiterId, 'admin')
    await refused(() => invite({ email: addr('p1'), role: 'recruiter' }, forged), 403, /Only an admin/)
    await refused(() => invite({ email: addr('p1b'), role: 'admin' }, forged), 403, /Only an admin can invite a recruiter or an admin\./)
  })

  it('P1: a removed user\'s token is 401 on every team route (GET, POST and DELETE)', async () => {
    const gone = await seedUser(env.DB, companyId, 'admin', { status: 'removed' })
    const t = await tokenFor(gone, 'admin')
    await refused(() => call('GET', '/api/team', undefined, t), 401, /Your session has ended/)
    await refused(() => invite({ email: addr('rm') }, t), 401, /Your session has ended/)
    const some = await invite({ email: addr('some') })
    await refused(() => call('DELETE', `/api/team/invitations/${some.body.data.id}`, undefined, t), 401, /Your session has ended/)
  })
})

describe('accepting an invitation with a role', () => {
  it('an admin invitation makes an admin, a recruiter invitation a recruiter', async () => {
    for (const role of ['admin', 'recruiter'] as const) {
      const email = addr(role)
      await invite({ email, role })
      const res = await accept((await queued(email))[0].token)
      expect(res.status).toBe(201)
      expect(res.body.data.user.role).toBe(role)
      expect(await env.DB.prepare('SELECT role, company_id FROM users WHERE email = ?').bind(email).first()).toEqual({ role, company_id: companyId })
      expect(await auditActions('invitation_accepted')).toContainEqual({ email, role })
    }
  })

  it('a role, a company or an id in the accept request changes nothing', async () => {
    const email = addr('plain')
    await invite({ email })
    const res = await accept((await queued(email))[0].token, { role: 'admin', company_id: 'elsewhere', id: 'chosen' })
    expect(res.status).toBe(201)
    const row = await env.DB.prepare('SELECT id, role, company_id FROM users WHERE email = ?').bind(email).first<{ id: string }>()
    expect(row).toMatchObject({ role: 'interviewer', company_id: companyId })
    expect(row!.id).not.toBe('chosen')
    expect(res.body.data.user.id).toBe(row!.id)
  })

  it('an invitation whose stored role is not a role is 410 and makes no user', async () => {
    const email = addr('badrole')
    await invite({ email, role: 'recruiter' })
    const [{ token }] = await queued(email)
    await env.DB.prepare('UPDATE invitations SET role = ? WHERE company_id = ? AND email = ?').bind('hiring_manager', companyId, email).run()
    const res = await accept(token)
    expect(res.status).toBe(410)
    expect(res.body.error).toBe('This invitation can no longer be used. Ask for a new one.')
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').bind(email).first()).toEqual({ n: 0 })
    const page = await call('GET', `/api/auth/invitations/${token}`, undefined, null)
    expect(page.status).toBe(410)
    expect(page.body.error).toBe('This invitation can no longer be used. Ask for a new one.')
    expect((await rowOf(email)) as unknown as { accepted_at: string | null }).toMatchObject({ accepted_at: null })
  })

  it('the accepted user\'s answer carries the permissions of that role', async () => {
    for (const role of ['admin', 'recruiter', 'interviewer'] as const) {
      const email = addr(`perm${role}`)
      await invite({ email, role })
      const res = await accept((await queued(email))[0].token)
      expect(res.body.data.user.permissions).toEqual(permissionsOf(role))
    }
  })
})

describe('the schedule form', () => {
  let jobId: string
  let candidateId: string
  beforeEach(async () => {
    jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
    candidateId = await insertCandidate(env.DB, companyId, jobId)
  })
  const schedule = (interviewer_email: string) =>
    call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, interviewer_email, scheduled_at: '2030-06-01T10:00:00.000Z', timezone: 'UTC' }, recruiter)
  const interviews = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(companyId).first<{ n: number }>())!.n

  it('a recruiter who schedules with an address that holds an expired admin invitation is 403, and no interview is made', async () => {
    const email = `exp.${testId('a')}@synthire-mail-test.dev`
    await invite({ email, role: 'admin' })
    await env.DB.prepare('UPDATE invitations SET expires_at = ? WHERE company_id = ? AND email = ?').bind('2020-01-01T00:00:00.000Z', companyId, email).run()
    await refused(() => schedule(email), 403, /invitation as an admin from an admin\. Only an admin can send it again\./)
    expect(await interviews()).toBe(0)
    expect((await rowOf(email))?.role).toBe('admin')
  })

  it('an unexpired invitation of any role is left alone and the interview is made', async () => {
    let made = 0
    for (const role of ['admin', 'recruiter', 'interviewer'] as const) {
      const email = `live${role}.${testId('a')}@synthire-mail-test.dev`
      await invite({ email, role })
      const before = await rowOf(email)
      expect((await schedule(email)).status, role).toBe(201)
      expect(await interviews(), role).toBe(++made)
      expect(await rowOf(email), role).toEqual(before)
      expect(await queued(email), role).toHaveLength(1)
    }
  })

  it('an address with no invitation is invited as an interviewer', async () => {
    const email = `new.${testId('a')}@synthire-mail-test.dev`
    expect((await schedule(email)).status).toBe(201)
    expect((await rowOf(email))?.role).toBe('interviewer')
    expect((await queued(email))[0].html).toContain('as an interviewer')
  })
})

describe('GET /api/team', () => {
  it('lists members with status and scheduled_interviews, says who "you" is, and never a password hash', async () => {
    const removed = await seedUser(env.DB, companyId, 'interviewer', { status: 'removed', createdAt: '2000-01-01 00:00:00' })
    const active = await seedUser(env.DB, companyId, 'interviewer', { createdAt: '2030-01-01 00:00:00' })
    const res = await call('GET', '/api/team')
    expect(res.status).toBe(200)
    expect(res.body.data.you).toBe(adminId)
    await invite({ email: addr('listed'), role: 'recruiter' })
    await invite({ email: addr('listed2') }, recruiter)
    const listed = (await call('GET', '/api/team')).body.data.invitations as { invited_by_id: string }[]
    expect(listed.map((i) => i.invited_by_id).sort()).toEqual([adminId, recruiterId].sort())
    const members = res.body.data.members as { id: string; status: string; removed_at: string | null; scheduled_interviews: number }[]
    const ids = members.map((m) => m.id)
    // Active members first (oldest first), removed ones after, even when the removed one is older.
    expect(ids.indexOf(active)).toBeLessThan(ids.indexOf(removed))
    expect(ids.at(-1)).toBe(removed)
    expect(members.find((m) => m.id === removed)).toMatchObject({ status: 'removed', scheduled_interviews: 0 })
    expect(members.find((m) => m.id === removed)!.removed_at).toEqual(expect.any(String))
    expect(members.find((m) => m.id === adminId)).toMatchObject({ status: 'active', removed_at: null })
    expect(JSON.stringify(res.body)).not.toContain('password')
    expect(Object.keys(members[0]).sort()).toEqual(['created_at', 'email', 'id', 'name', 'removed_at', 'role', 'scheduled_interviews', 'status'])
  })

  it('counts only scheduled interviews of this company for each member', async () => {
    const member = await seedUser(env.DB, companyId, 'interviewer')
    const jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
    const candidateId = await insertCandidate(env.DB, companyId, jobId)
    const ids = { companyId, jobId, candidateId, interviewerId: member }
    await insertInterview(env.DB, ids)
    await insertInterview(env.DB, ids)
    await insertInterview(env.DB, ids, { status: 'completed' })
    // The same user id on a row of another company: not counted here.
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId))).id
    await insertInterview(env.DB, { companyId: other.companyId, jobId: otherJob, candidateId: await insertCandidate(env.DB, other.companyId, otherJob), interviewerId: member })
    const res = await call('GET', '/api/team')
    expect(res.body.data.members.find((m: { id: string }) => m.id === member).scheduled_interviews).toBe(2)
  })

  it('401 without a token, 403 for an interviewer, 404 for a path that is no route (recruiter)', async () => {
    expect((await call('GET', '/api/team', undefined, null)).status).toBe(401)
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    expect((await call('GET', '/api/team', undefined, await tokenFor(interviewerId, 'interviewer'))).status).toBe(403)
    expect((await call('GET', '/api/team/nothing', undefined, await tokenFor(interviewerId, 'interviewer'))).status).toBe(403)
    expect((await call('GET', '/api/team/nothing', undefined, recruiter)).status).toBe(404)
  })
})

// TESTING.md §3: happy is the 403 of each race; variants are POST and DELETE; boundaries, invalid input and empty are N/A
// (the request is valid, the change lands between the read and the write); error contract is the 403 text plus the unchanged rows.
describe('P3 under a race — the role rule is in the statements', () => {
  /** The admin's stronger invitation lands between the route's read and its write. */
  const adminSendsAs = (email: string, role: Role) => racing(async () => { expect((await invite({ email, role })).status).toBe(201) })
  const sentRows = async (email: string) =>
    (await auditActions('invitation_sent')).filter((d) => d.email === email)

  it('POST: a recruiter\'s send is 403 when an admin made the invitation a recruiter\'s one after the read; the admin\'s link, row, email and audit rows stay', async () => {
    const email = addr('race')
    await invite({ email })
    const res = await call('POST', '/api/team/invitations', { email }, recruiter, adminSendsAs(email, 'recruiter'))
    expect(res.status).toBe(403)
    expect(res.body).toMatchObject({ success: false })
    expect(res.body.error).toMatch(/This address has an invitation as a recruiter from an admin\. Only an admin can send it again\./)
    const mails = await queued(email)
    expect(mails).toHaveLength(1) // the admin's; it replaced the first send, and the recruiter's queued nothing
    expect(await rowOf(email)).toMatchObject({ role: 'recruiter', invited_by: adminId, token_hash: await hashToken(mails[0].token) })
    expect(await sentRows(email)).toEqual([{ email, role: 'interviewer' }, { email, role: 'recruiter' }])
  })

  it('DELETE: a recruiter\'s withdrawal is 403 when an admin made the invitation a recruiter\'s one after the read; it stays pending, its email stays, no audit row', async () => {
    const email = addr('racedel')
    await invite({ email })
    const id = (await rowOf(email))!.id
    const res = await call('DELETE', `/api/team/invitations/${id}`, undefined, recruiter, adminSendsAs(email, 'recruiter'))
    expect(res.status).toBe(403)
    expect(res.body).toMatchObject({ success: false })
    expect(res.body.error).toMatch(/Only an admin can withdraw/)
    expect(await rowOf(email)).toMatchObject({ id, role: 'recruiter', revoked_at: null })
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ? AND status = 'pending'").bind(email).first()).toEqual({ n: 1 })
    expect(await auditActions('invitation_withdrawn')).toEqual([])
  })

  it('a recruiter\'s statements do not touch a pending row whose stored role is not a role (the SQL fails closed as canInvite does)', async () => {
    const id = await insertInvitation(env.DB, companyId, adminId)
    await env.DB.prepare('UPDATE invitations SET role = ? WHERE id = ?').bind('hiring_manager', id).run()
    const email = (await env.DB.prepare('SELECT email FROM invitations WHERE id = ?').bind(id).first<{ email: string }>())!.email
    const handle = invitableRoles({ role: 'recruiter' })
    const [revoked] = await env.DB.batch([revokeInvitationStatement(env.DB, id, companyId, new Date().toISOString(), handle)])
    expect(revoked.meta.changes).toBe(0)
    const [upserted] = await env.DB.batch([
      upsertInvitationStatement(env.DB, { id: 'x', company_id: companyId, email, role: 'interviewer', token_hash: 'h', invited_by: recruiterId, expires_at: '2099-01-01T00:00:00.000Z' }, handle),
    ])
    expect(upserted.results).toHaveLength(0)
    expect(await env.DB.prepare('SELECT role, revoked_at, token_hash FROM invitations WHERE id = ?').bind(id).first()).toEqual({ role: 'hiring_manager', revoked_at: null, token_hash: `hash-${id}` })
  })
})
