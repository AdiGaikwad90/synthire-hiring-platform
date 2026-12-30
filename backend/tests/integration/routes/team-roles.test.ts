import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { decodeJwt } from 'jose'
import { renderTemplate } from '../../../src/services/email/templates'
import { hashToken } from '../../../src/middleware/auth'
import { invitableRoles } from '../../../src/middleware/authorize'
import { revokeInvitationStatement, upsertInvitationStatement } from '../../../src/db/queries/invitations'
import { ensureInvited } from '../../../src/services/team/invite'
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
    users: await env.DB.prepare('SELECT id, role, status, email, name FROM users WHERE company_id = ? ORDER BY id').bind(companyId).all().then((r) => r.results),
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
  const schedule = (interviewer_email: string, t: string = recruiter) =>
    call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, interviewer_email, scheduled_at: '2030-06-01T10:00:00.000Z', timezone: 'UTC' }, t)
  const interviews = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(companyId).first<{ n: number }>())!.n

  it('a recruiter who schedules with an address that holds an expired admin invitation is 403, and no interview is made', async () => {
    const email = `exp.${testId('a')}@synthire-mail-test.dev`
    await invite({ email, role: 'admin' })
    await env.DB.prepare('UPDATE invitations SET expires_at = ? WHERE company_id = ? AND email = ?').bind('2020-01-01T00:00:00.000Z', companyId, email).run()
    await refused(() => schedule(email), 403, /invitation as an admin from an admin\. Only an admin can send it again\./)
    expect(await interviews()).toBe(0)
    expect((await rowOf(email))?.role).toBe('admin')
  })

  const expire = (email: string) => env.DB.prepare('UPDATE invitations SET expires_at = ? WHERE company_id = ? AND email = ?').bind('2020-01-01T00:00:00.000Z', companyId, email).run()

  it('the stored row decides (M2): a token that says admin for a row that says recruiter cannot replace an expired recruiter or admin invitation (403); nothing changes', async () => {
    const stale = await tokenFor(recruiterId, 'admin') // the token is the stale one; the row says recruiter
    for (const role of ['recruiter', 'admin'] as const) {
      const email = `stale${role}.${testId('a')}@synthire-mail-test.dev`
      await invite({ email, role })
      await expire(email)
      const before = await rowOf(email)
      await refused(() => schedule(email, stale), 403, /Only an admin can send it again\./)
      expect(await interviews(), role).toBe(0)
      expect(await rowOf(email), role).toEqual(before)
      expect(await queued(email), role).toHaveLength(1) // the admin's own, from the first send
    }
  })

  it('the stored row decides (M2): a token that says admin for a row that says recruiter invites a free address as an interviewer (201)', async () => {
    const email = `free.${testId('a')}@synthire-mail-test.dev`
    expect((await schedule(email, await tokenFor(recruiterId, 'admin'))).status).toBe(201)
    expect(await rowOf(email)).toMatchObject({ role: 'interviewer', invited_by: recruiterId })
  })

  it('the stored row decides (M2), the other way: a token that says recruiter for a row that says admin replaces an expired admin invitation with an interviewer one (201)', async () => {
    const email = `up.${testId('a')}@synthire-mail-test.dev`
    await invite({ email, role: 'admin' })
    await expire(email)
    const before = await rowOf(email)
    expect((await schedule(email, await tokenFor(adminId, 'recruiter'))).status).toBe(201)
    const after = await rowOf(email)
    expect(after).toMatchObject({ role: 'interviewer', invited_by: adminId })
    expect(after!.token_hash).not.toBe(before!.token_hash)
  })

  it('a caller demoted to interviewer whose token still says recruiter gets the plain 403 when scheduling has to invite; nothing is made', async () => {
    // Refused right (the stored row may not invite), but nobody asked for a recruiter or an admin: not that sentence.
    const demoted = await seedUser(env.DB, companyId, 'interviewer')
    const email = `demoted.${testId('a')}@synthire-mail-test.dev`
    const stale = await tokenFor(demoted, 'recruiter')
    await refused(() => schedule(email, stale), 403, /^Forbidden: insufficient permissions$/)
    expect(await interviews()).toBe(0)
    expect(await rowOf(email)).toBeNull()
  })

  it('ensureInvited takes no role from its caller: the type refuses one, and the stored row decides', async () => {
    const email = `typed.${testId('a')}@synthire-mail-test.dev`
    await invite({ email, role: 'admin' })
    await expire(email)
    const before = await rowOf(email)
    const run = ensureInvited(env.DB, {
      companyId, companyName: 'Test Co', email, role: 'interviewer', frontendUrl: 'https://app.example.com',
      // @ts-expect-error — the inviter's role is read from their row (liveActor), never passed in
      invitedBy: { id: recruiterId, name: 'Test Recruiter', role: 'admin' },
    })
    // The row says recruiter, so the expired admin invitation is not theirs to replace, whatever was passed.
    await expect(run).rejects.toMatchObject({ statusCode: 403, message: expect.stringMatching(/Only an admin can send it again\./) })
    expect(await rowOf(email)).toEqual(before)
  })

  it('a caller with no active row is 401 when scheduling has to invite, and no interview is made', async () => {
    const gone = await seedUser(env.DB, companyId, 'recruiter', { status: 'removed' })
    const email = `gone.${testId('a')}@synthire-mail-test.dev`
    expect((await schedule(email, await tokenFor(gone, 'recruiter'))).status).toBe(401)
    expect(await interviews()).toBe(0)
    expect(await rowOf(email)).toBeNull()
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

  // M1: the caller must still hold the right, in the statements of the withdrawal.
  const ACCESS_CHANGED_MSG = 'Your access changed. Reload the page and try again.'
  const demoted = (id: string, role: Role) => racing(async () => { await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(role, id).run() })
  const withdrawing = async (as: Role, to: Role, invited: Role) => {
    const sender = await seedUser(env.DB, companyId, as)
    const email = addr(`m1${invited}`)
    await invite({ email, role: invited })
    const id = (await rowOf(email))!.id
    const before = await snapshot()
    const res = await call('DELETE', `/api/team/invitations/${id}`, undefined, await tokenFor(sender, as), demoted(sender, to))
    return { res, id, email, before }
  }

  it('DELETE (M1): an admin lowered to recruiter just before the batch cannot withdraw a recruiter invitation: 409, still pending, its email queued, no audit row', async () => {
    const { res, id, email, before } = await withdrawing('admin', 'recruiter', 'recruiter')
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false, error: ACCESS_CHANGED_MSG })
    expect(await rowOf(email)).toMatchObject({ id, revoked_at: null })
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ? AND status = 'pending'").bind(email).first()).toEqual({ n: 1 })
    expect(await auditActions('invitation_withdrawn')).toEqual([])
    expect((await snapshot()).invitations).toEqual(before.invitations)
  })

  it('DELETE (M1): a recruiter lowered to interviewer just before the batch cannot withdraw an interviewer invitation: 409, nothing written', async () => {
    const { res, id, email } = await withdrawing('recruiter', 'interviewer', 'interviewer')
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false, error: ACCESS_CHANGED_MSG })
    expect(await rowOf(email)).toMatchObject({ id, revoked_at: null })
    expect(await auditActions('invitation_withdrawn')).toEqual([])
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ? AND status = 'pending'").bind(email).first()).toEqual({ n: 1 })
  })

  it('DELETE (M1): an admin lowered to recruiter just before the batch still withdraws an interviewer invitation (a recruiter may): 200, one audit row', async () => {
    const { res, id, email } = await withdrawing('admin', 'recruiter', 'interviewer')
    expect(res.status).toBe(200)
    expect(await rowOf(email)).toMatchObject({ id, revoked_at: expect.any(String) })
    expect(await auditActions('invitation_withdrawn')).toEqual([{ email }])
  })

  it('a recruiter\'s statements do not touch a pending row whose stored role is not a role (the SQL fails closed as canInvite does)', async () => {
    const id = await insertInvitation(env.DB, companyId, adminId)
    await env.DB.prepare('UPDATE invitations SET role = ? WHERE id = ?').bind('hiring_manager', id).run()
    const email = (await env.DB.prepare('SELECT email FROM invitations WHERE id = ?').bind(id).first<{ email: string }>())!.email
    const handle = invitableRoles({ role: 'recruiter' })
    const [revoked] = await env.DB.batch([revokeInvitationStatement(env.DB, id, companyId, new Date().toISOString(), handle)])
    expect(revoked.meta.changes).toBe(0)
    const [upserted] = await env.DB.batch([
      upsertInvitationStatement(env.DB, { id: 'x', company_id: companyId, email, role: 'interviewer', token_hash: 'h', invited_by: recruiterId, expires_at: '2099-01-01T00:00:00.000Z', inviter_roles: ['admin', 'recruiter'] }, handle),
    ])
    expect(upserted.results).toHaveLength(0)
    expect(await env.DB.prepare('SELECT role, revoked_at, token_hash FROM invitations WHERE id = ?').bind(id).first()).toEqual({ role: 'hiring_manager', revoked_at: null, token_hash: `hash-${id}` })
  })
})


// TESTING.md §3: boundaries and empty are N/A (the body is one enum value: its edges are the invalid-input case, and there is no list or number to be empty or at a limit);
// the rest are the happy, variants, invalid, error (409/404/403) and race tests below.
describe('PATCH /api/team/members/:id — change a role', () => {
  let adminB: string, tokenB: string, member: string
  beforeEach(async () => {
    adminB = await seedUser(env.DB, companyId, 'admin', { name: 'Bea Admin' })
    tokenB = await tokenFor(adminB, 'admin')
    member = await seedUser(env.DB, companyId, 'interviewer', { name: 'Ivy Interviewer', email: addr('ivy') })
  })
  const change = (id: string, role: unknown, t: string | null = admin, over: Partial<Env> = {}) => call('PATCH', `/api/team/members/${id}`, { role }, t, over)
  const roleOf = (id: string) => env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(id).first<{ role: string }>().then((r) => r!.role)
  const changes = () => env.DB.prepare("SELECT target_id, actor_id, detail FROM audit_log WHERE company_id = ? AND action = 'role_changed'").bind(companyId).all<{ target_id: string; actor_id: string; detail: string }>().then((r) => r.results)
  const teamMails = () => env.DB.prepare("SELECT recipient_email, template_data FROM email_queue WHERE company_id = ? AND email_type = 'team_change'").bind(companyId).all<{ recipient_email: string; template_data: string }>().then((r) => r.results)
  const activeAdmins = (co: string) => env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND role = 'admin' AND status = 'active'").bind(co).first<{ n: number }>().then((r) => r!.n)
  const pendingOf = (userId: string) => env.DB.prepare('SELECT email, role FROM invitations WHERE invited_by = ? AND revoked_at IS NULL AND accepted_at IS NULL ORDER BY email').bind(userId).all<{ email: string; role: string }>().then((r) => r.results)
  const unsentInvites = () => env.DB.prepare("SELECT recipient_email FROM email_queue WHERE company_id = ? AND email_type = 'team_invite' AND status = 'pending' ORDER BY recipient_email").bind(companyId).all<{ recipient_email: string }>().then((r) => r.results.map((x) => x.recipient_email))

  it('happy: an admin makes an interviewer a recruiter; the row, the answer and the audit row agree', async () => {
    const res = await change(member, 'recruiter')
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ id: member, name: 'Ivy Interviewer', email: expect.any(String), role: 'recruiter', status: 'active' })
    expect(await roleOf(member)).toBe('recruiter')
    expect(await changes()).toEqual([{ target_id: member, actor_id: adminId, detail: JSON.stringify({ from: 'interviewer', to: 'recruiter' }) }])
  })

  it('variants: each of the six changes between the three roles', async () => {
    const roles: Role[] = ['admin', 'recruiter', 'interviewer']
    for (const from of roles) for (const to of roles.filter((r) => r !== from)) {
      const id = await seedUser(env.DB, companyId, from)
      const res = await change(id, to)
      expect(res.status, `${from} -> ${to}`).toBe(200)
      expect(res.body.data.role).toBe(to)
      expect(await roleOf(id), `${from} -> ${to}`).toBe(to)
    }
    expect(await changes()).toHaveLength(6)
  })

  it('variants: the same role again is 200 and writes no audit row, no email and no change', async () => {
    const before = await snapshot()
    const res = await change(member, 'interviewer')
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ id: member, role: 'interviewer', status: 'active' })
    expect(await snapshot()).toEqual(before)
    expect(await changes()).toEqual([])
    expect(await teamMails()).toEqual([])
  })

  // The limit of C9: a role change does not end a session. The row decides the team routes (P1), but a token
  // already given says the old role for up to 15 minutes; the new role is in the next refresh.
  it('the new role is in the member\'s next refresh, and the old token keeps the old role until then (C9)', async () => {
    const old = await tokenFor(member, 'interviewer')
    expect((await change(member, 'recruiter')).status).toBe(200)
    expect(decodeJwt(old).role).toBe('interviewer') // a token is not rewritten
    const raw = `refresh-${testId('c9')}`
    await env.DB.prepare('INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(testId('rt'), member, await hashToken(raw), Math.floor(Date.now() / 1000) + 3600, Math.floor(Date.now() / 1000)).run()
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request('https://test.local/api/auth/refresh', { method: 'POST', headers: { Cookie: `synthire_refresh=${raw}` } }), env as unknown as Env, ctx)
    await waitOnExecutionContext(ctx)
    const body = (await res.json()) as { data: { token: string; user: { role: string } } }
    expect(res.status).toBe(200)
    expect(body.data.user.role).toBe('recruiter')
    expect(decodeJwt(body.data.token).role).toBe('recruiter')
  })

  it('invalid: role "owner", "", 5, null and a missing body are 422; nothing changes', async () => {
    for (const role of ['owner', '', 5, null, 'Admin'])
      await refused(() => change(member, role), 422, { field: 'role' })
    await refused(() => call('PATCH', `/api/team/members/${member}`, {}), 422, { field: 'role' })
    await refused(() => call('PATCH', `/api/team/members/${member}`), 422, { field: 'role' })
    expect(await roleOf(member)).toBe('interviewer')
  })

  it('error: self is 409; a removed member is 409; an id of another company and an unknown id are 404', async () => {
    await refused(() => change(adminId, 'recruiter'), 409, /^You cannot change your own role\. Ask another admin\.$/)
    const gone = await seedUser(env.DB, companyId, 'recruiter', { status: 'removed' })
    await refused(() => change(gone, 'admin'), 409, /^This person was removed from the team\. Bring them back first\.$/)
    const foreign = await seedCompanyAndRecruiter(env.DB)
    await refused(() => change(foreign.recruiterId, 'admin'), 404, /^Member not found$/)
    expect(await roleOf(foreign.recruiterId)).toBe('recruiter')
    await refused(() => change(testId('nobody'), 'admin'), 404, /^Member not found$/)
  })

  it('error: a recruiter and an interviewer are 403 with a malformed body too; nothing changes', async () => {
    const interviewer = await tokenFor(member, 'interviewer')
    for (const t of [recruiter, interviewer]) {
      await refused(() => change(member, 'admin', t), 403, /Forbidden/)
      await refused(() => change(member, 'owner', t), 403, /Forbidden/)
      await refused(() => call('PATCH', `/api/team/members/${member}`, undefined, t), 403, /Forbidden/)
    }
    await refused(() => change(member, 'admin', null), 401, /./)
  })

  it('P1: a token that says admin for a row that says recruiter is 403', async () => {
    const forged = await tokenFor(recruiterId, 'admin')
    await refused(() => change(member, 'admin', forged), 403, /Forbidden/)
  })

  it('P2: lowering an admin withdraws the recruiter and admin invitations that admin sent, with their unsent emails; the interviewer ones stay', async () => {
    const [r, a, i, other] = [addr('wr'), addr('wa'), addr('wi'), addr('wo')]
    await invite({ email: r, role: 'recruiter' }, tokenB)
    await invite({ email: a, role: 'admin' }, tokenB)
    await invite({ email: i, role: 'interviewer' }, tokenB)
    await invite({ email: other, role: 'recruiter' }, admin) // another admin's: not touched
    const res = await change(adminB, 'interviewer')
    expect(res.status).toBe(200)
    expect((await pendingOf(adminB)).map((x) => x.email)).toEqual([i])
    expect(await unsentInvites()).toEqual([i, other].sort())
    expect((await auditActions('invitation_withdrawn')).map((d) => d.email).sort()).toEqual([r, a].sort())
    const rows = await env.DB.prepare("SELECT actor_id, target_type FROM audit_log WHERE company_id = ? AND action = 'invitation_withdrawn'").bind(companyId).all()
    expect(rows.results).toEqual([{ actor_id: adminId, target_type: 'invitation' }, { actor_id: adminId, target_type: 'invitation' }])
    expect((await rowOf(other))).toMatchObject({ revoked_at: null })
  })

  it('P2: lowering an admin to recruiter withdraws the admin and recruiter invitations, an expired one too, and keeps the interviewer one', async () => {
    const cases = { admin: addr('ra'), recruiter: addr('rr'), expired: addr('re'), interviewer: addr('ri') }
    await invite({ email: cases.admin, role: 'admin' }, tokenB)
    await invite({ email: cases.recruiter, role: 'recruiter' }, tokenB)
    await invite({ email: cases.expired, role: 'admin' }, tokenB)
    await invite({ email: cases.interviewer, role: 'interviewer' }, tokenB)
    await env.DB.prepare('UPDATE invitations SET expires_at = ? WHERE company_id = ? AND email = ?').bind('2020-01-01T00:00:00.000Z', companyId, cases.expired).run()
    expect((await change(adminB, 'recruiter')).status).toBe(200)
    expect((await pendingOf(adminB)).map((x) => x.email), 'kept').toEqual([cases.interviewer])
    expect((await auditActions('invitation_withdrawn')).map((d) => d.email).sort(), 'withdrawn').toEqual([cases.admin, cases.recruiter, cases.expired].sort())
    for (const email of [cases.admin, cases.recruiter, cases.expired]) expect(await rowOf(email), email).toMatchObject({ revoked_at: expect.any(String) })
  })

  it('P2: lowering a recruiter or raising an interviewer withdraws nothing', async () => {
    const e = addr('keep')
    await invite({ email: e, role: 'interviewer' }, recruiter)
    expect((await change(recruiterId, 'interviewer')).status).toBe(200)
    expect((await change(member, 'admin')).status).toBe(200)
    expect(await auditActions('invitation_withdrawn')).toEqual([])
    expect((await pendingOf(recruiterId)).map((x) => x.email)).toEqual([e])
  })

  it('two admins lower each other at the same moment: one is 200, the other 409, and the company has an active admin (Review Focus 2)', async () => {
    const [a, b] = await Promise.all([change(adminB, 'recruiter', admin), change(adminId, 'recruiter', tokenB)])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect([a, b].find((x) => x.status === 409)!.body.error).toBe('This member was changed by someone else. Reload the page and try again.')
    expect(await activeAdmins(companyId)).toBe(1)
    expect(await changes()).toHaveLength(1)
  })

  it('a change that loses to another change of the same member writes no audit row, queues no email and withdraws nothing', async () => {
    await invite({ email: addr('lost'), role: 'admin' }, tokenB)
    const before = await snapshot()
    const res = await change(adminB, 'interviewer', admin, racing(async () => {
      await env.DB.prepare("UPDATE users SET role = 'recruiter' WHERE id = ?").bind(adminB).run()
    }))
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false, error: 'This member was changed by someone else. Reload the page and try again.' })
    expect(await roleOf(adminB)).toBe('recruiter') // the other change stands
    expect(await changes()).toEqual([])
    expect(await teamMails()).toEqual([])
    expect(await auditActions('invitation_withdrawn')).toEqual([])
    expect((await snapshot()).invitations).toEqual(before.invitations)
    expect((await snapshot()).emails).toBe(before.emails)
  })

  it('P10: the member gets one team_change email with both roles, the company and who changed it; the same role again and every refused request queue none', async () => {
    await change(member, 'interviewer')
    await change(adminId, 'recruiter')
    await change(member, 'owner')
    expect(await teamMails()).toEqual([])
    expect((await change(member, 'recruiter')).status).toBe(200)
    const mails = await teamMails()
    expect(mails).toHaveLength(1)
    const data = JSON.parse(mails[0].template_data)
    const to = (await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(member).first<{ email: string }>())!.email
    expect(mails[0].recipient_email).toBe(to)
    const company = (await env.DB.prepare('SELECT name FROM companies WHERE id = ?').bind(companyId).first<{ name: string }>())!.name
    expect(data).toMatchObject({ change: 'role_changed', name: 'Ivy Interviewer', companyName: company, actorName: 'Ada Admin' })
    const { subject, html } = renderTemplate('team_change', data as TemplateData)
    expect(subject).toContain(company)
    expect(html).toContain(`Your role at ${company} on Synthire changed from an interviewer to a recruiter. Ada Admin made the change.`)
  })

  it('P10: the email names no candidate, job or interview, and holds no link with a token', async () => {
    await change(member, 'admin')
    const [mail] = await teamMails()
    const data = JSON.parse(mail.template_data)
    expect(Object.keys(data).sort()).toEqual(['actorName', 'change', 'companyName', 'fromRole', 'name', 'toRole'])
    const { html } = renderTemplate('team_change', data as TemplateData)
    expect(html).not.toMatch(/href=/i)
    expect(html).not.toMatch(/https?:\/\//i)
  })
})

// TESTING.md §3: happy and variants are the first-time and replaced sends of each role; boundaries and empty are N/A (no count or list is involved);
// invalid input is the body of the invite tests above; the error contract is the 409 of a sender whose row changed (P2), asserted with nothing written.
describe('P2 under a race — the inviter must still hold what the invitation needs, in the statement', () => {
  const ACCESS_CHANGED = 'Your access changed. Reload the page and try again.'
  const nothingFor = async (email: string) => {
    expect(await rowOf(email)).toBeNull()
    expect(await queued(email)).toHaveLength(0)
    expect((await auditActions('invitation_sent')).filter((d) => d.email === email)).toEqual([])
  }

  it('an admin\'s recruiter invitation that lands after another admin made the sender a recruiter is 409; no invitation, email or audit row', async () => {
    const other = await seedUser(env.DB, companyId, 'admin')
    const sender = await seedUser(env.DB, companyId, 'admin')
    const email = addr('p2')
    const res = await call('POST', '/api/team/invitations', { email, role: 'recruiter' }, await tokenFor(sender, 'admin'),
      racing(async () => { expect((await call('PATCH', `/api/team/members/${sender}`, { role: 'recruiter' }, await tokenFor(other, 'admin'))).status).toBe(200) }))
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false, error: ACCESS_CHANGED })
    await nothingFor(email)
  })

  it('the same for a sender whose row became removed', async () => {
    const sender = await seedUser(env.DB, companyId, 'admin')
    const email = addr('p2rm')
    const res = await call('POST', '/api/team/invitations', { email, role: 'interviewer' }, await tokenFor(sender, 'admin'),
      racing(async () => { await env.DB.prepare("UPDATE users SET status = 'removed' WHERE id = ?").bind(sender).run() }))
    expect(res.status).toBe(409)
    expect(res.body.error).toBe(ACCESS_CHANGED)
    await nothingFor(email)
  })

  it('the schedule route: a sender made an interviewer in between writes no interview, invitation or email', async () => {
    const job = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
    const candidate = await insertCandidate(env.DB, companyId, job)
    const email = addr('sched')
    const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(companyId).first<{ n: number }>()
    const res = await call('POST', '/api/interviews', { candidate_id: candidate, job_id: job, interviewer_email: email, scheduled_at: '2030-05-01T10:00:00.000Z' }, recruiter,
      racing(async () => { await env.DB.prepare("UPDATE users SET role = 'interviewer' WHERE id = ?").bind(recruiterId).run() }))
    expect(res.status).toBe(409)
    expect(res.body.error).toBe(ACCESS_CHANGED)
    await nothingFor(email)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(companyId).first()).toEqual(before)
  })

  it('the normal paths still work: a first invitation of each role and a replaced one', async () => {
    for (const role of ['admin', 'recruiter', 'interviewer'] as Role[]) {
      const email = addr(`ok${role}`)
      expect((await invite({ email, role })).status).toBe(201)
      expect((await invite({ email, role })).status).toBe(201)
      expect((await rowOf(email))?.role).toBe(role)
    }
  })
})
