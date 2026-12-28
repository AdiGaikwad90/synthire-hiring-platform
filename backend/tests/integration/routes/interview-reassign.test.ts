import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import type { Env } from '../../../src/types/bindings'
import type { Role } from '../../../src/types/auth'
import { racing } from '../../setup/racing'
import { seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, signTestToken, authHeader, testId } from '../../setup/factories'

/**
 * SYN-166. A removal leaves its member's scheduled interviews with no interviewer. `PATCH /api/interviews/:id
 * { interviewer_id }` names a new one for a scheduled interview: one batch, the `interviewer_assigned` audit row
 * and one conditional UPDATE, then the emails after the response. And `POST /api/interviews` refuses a removed member.
 */
const FUTURE = '2030-06-12T21:00:00.000Z'
const DAY = 24 * 60 * 60 * 1000
const NOTES = 'Probe the 2021 gap.'
const STATE_CHANGED = 'This interview was changed by someone else. Reload it and try again.'
const NOT_ON_TEAM = 'This interviewer is not on your team.'
const REMOVED = 'This person was removed from your team.'
const IS_CANDIDATE = 'The interviewer cannot be the candidate. Name someone else to run the interview.'
const NEW_INTERVIEWER = 'The interview has another interviewer now — not sent'

let companyId: string, recruiterId: string, adminId: string, jobId: string, candidateId: string, candidateEmail: string
let ann: string, ben: string, recruiter: string, admin: string
let fetchSpy: ReturnType<typeof vi.spyOn>

const tokenFor = (sub: string, role: Role, company = companyId) => signTestToken(env.JWT_SECRET, { sub, company_id: company, role })
const emailOf = (userId: string) => `${userId}@test.local`
const providerUp = () => fetchSpy.mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
/** Every send fails, so what is queued stays pending (a retry): an email that has not gone out yet. */
const providerDown = () => fetchSpy.mockResolvedValue(new Response('down', { status: 500 }))

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  adminId = await seedUser(env.DB, companyId, 'admin', { name: 'Ada Admin' })
  ann = await seedUser(env.DB, companyId, 'interviewer', { name: 'Ann Interviewer' })
  ben = await seedUser(env.DB, companyId, 'interviewer', { name: 'Ben Interviewer' })
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Data Engineer' }))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId, 'Dana Cho')
  // Mixed case, and not a reserved test domain: the queue would skip such an email at once instead of leaving it pending.
  candidateEmail = `Dana.${candidateId}@Acme.io`
  await env.DB.prepare('UPDATE candidates SET email = ? WHERE id = ?').bind(candidateEmail, candidateId).run()
  recruiter = await tokenFor(recruiterId, 'recruiter')
  admin = await tokenFor(adminId, 'admin')
  fetchSpy = vi.spyOn(globalThis, 'fetch')
  providerUp()
})
afterEach(() => fetchSpy.mockRestore())

type Json = { success: boolean; data: any; error?: string; details?: { fieldErrors: Record<string, string[] | undefined> } }
async function call(method: string, path: string, body?: unknown, t: string | null = recruiter, over: Partial<Env> = {}) {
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

/** An interview made the way the app makes one. With no interviewer by default: what a removal leaves. */
async function scheduled(over: Record<string, unknown> = {}): Promise<string> {
  const res = await call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, scheduled_at: FUTURE, timezone: 'UTC', ...over })
  expect(res.status).toBe(201)
  return res.body.data.id as string
}
const assign = (id: string, interviewer_id: unknown, t: string | null = recruiter, over: Partial<Env> = {}) =>
  call('PATCH', `/api/interviews/${id}`, { interviewer_id }, t, over)

type Mail = { recipient_email: string; email_type: string; status: string; last_error: string | null; template_data: string; scheduled_for: string }
/** The emails of one interview (found by `interviewId` in their data), to one address or to anyone. */
const mails = (interviewId: string, to?: string) =>
  env.DB.prepare(
    `SELECT recipient_email, email_type, status, last_error, template_data, scheduled_for FROM email_queue
      WHERE json_extract(template_data, '$.interviewId') = ? AND (?2 IS NULL OR recipient_email = ?2) ORDER BY recipient_email, email_type`,
  ).bind(interviewId, to ?? null).all<Mail>().then((r) => r.results)
const interviewRow = (id: string) =>
  env.DB.prepare('SELECT interviewer_id, interviewer_email, status FROM interviews WHERE id = ?').bind(id).first()
const assignedRows = (id: string) =>
  env.DB.prepare("SELECT actor_id, target_type, target_id, candidate_id, job_id, detail FROM audit_log WHERE action = 'interviewer_assigned' AND target_id = ?")
    .bind(id).all().then((r) => r.results)

/** Every row a change of interviewer may write, for the company. */
async function snapshot() {
  const rows = (sql: string) => env.DB.prepare(sql).bind(companyId).all().then((r) => r.results)
  return {
    interviews: await rows('SELECT * FROM interviews WHERE company_id = ? ORDER BY id'),
    emails: await rows('SELECT * FROM email_queue WHERE company_id = ? ORDER BY id'),
    audit: await rows('SELECT * FROM audit_log WHERE company_id = ? ORDER BY id'),
    invitations: await rows('SELECT * FROM invitations WHERE company_id = ? ORDER BY id'),
  }
}
/** A refusal: the status, the error shape (for a 422 the field and its message) and nothing written. */
async function refused(run: () => Promise<{ status: number; body: Json }>, status: number, expected: RegExp | { field: string; message?: string }) {
  const before = await snapshot()
  const res = await run()
  expect(res.status).toBe(status)
  expect(res.body).toMatchObject({ success: false, data: null, error: expect.any(String) })
  if (expected instanceof RegExp) expect(res.body.error).toMatch(expected)
  else {
    expect(res.body.error).toBe('Validation failed')
    const errors = res.body.details!.fieldErrors[expected.field]
    expect(errors).toBeDefined()
    if (expected.message) expect(errors).toEqual([expected.message])
  }
  expect(await snapshot()).toEqual(before)
}

// TESTING.md §3, for the route: happy = the first test; variants = from a member, from an invited address, a recruiter or an
// admin as the interviewer; boundaries = under 24 hours ahead; invalid input = the 422 tests; empty = the same interviewer
// again (nothing to change); error contract = the 409/404/403/401 test and the race tests.
describe('PATCH /api/interviews/:id { interviewer_id }', () => {
  it('happy: an unassigned interview gets an interviewer; they get the link and, more than 24 hours ahead, the reminder', async () => {
    const id = await scheduled()
    const res = await assign(id, ben)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({
      id, status: 'scheduled', interviewer_id: ben, interviewer_email: null,
      interviewer_name: 'Ben Interviewer', candidate_name: 'Dana Cho', job_title: 'Data Engineer',
    })
    expect(await interviewRow(id)).toEqual({ interviewer_id: ben, interviewer_email: null, status: 'scheduled' })
    expect(await assignedRows(id)).toEqual([
      { actor_id: recruiterId, target_type: 'interview', target_id: id, candidate_id: candidateId, job_id: jobId, detail: JSON.stringify({ from: null }) },
    ])

    const [reminder, link] = await mails(id, emailOf(ben))
    expect([reminder.email_type, link.email_type]).toEqual(['interview_reminder', 'magic_link'])
    expect(JSON.parse(link.template_data)).toMatchObject({
      interviewId: id, interviewerName: 'Ben Interviewer', candidateName: 'Dana Cho', jobTitle: 'Data Engineer', scheduledAt: FUTURE, timeZone: 'UTC',
    })
    expect(JSON.parse(reminder.template_data)).toMatchObject({ interviewId: id, recipientRole: 'interviewer', recipientName: 'Ben Interviewer', scheduledAt: FUTURE })
    expect(Date.parse(reminder.scheduled_for)).toBe(Date.parse(FUTURE) - DAY)
  })

  it('variants: from one member to another — the first one\'s unsent link and reminder are skipped, the candidate\'s are not', async () => {
    providerDown()
    const id = await scheduled({ interviewer_id: ann })
    providerUp()
    const toCandidate = await mails(id, candidateEmail)
    expect(toCandidate.map((m) => [m.email_type, m.status])).toEqual([['interview_reminder', 'pending'], ['interview_scheduled', 'pending']])
    expect((await mails(id, emailOf(ann))).map((m) => [m.email_type, m.status])).toEqual([['interview_reminder', 'pending'], ['magic_link', 'pending']])

    expect((await assign(id, ben)).status).toBe(200)
    expect((await mails(id, emailOf(ann))).map((m) => [m.email_type, m.status, m.last_error])).toEqual([
      ['interview_reminder', 'skipped', NEW_INTERVIEWER], ['magic_link', 'skipped', NEW_INTERVIEWER],
    ])
    expect(await mails(id, candidateEmail)).toEqual(toCandidate)
    expect((await mails(id, emailOf(ben))).map((m) => m.email_type)).toEqual(['interview_reminder', 'magic_link'])
    expect((await assignedRows(id)).map((r) => (r as { detail: string }).detail)).toEqual([JSON.stringify({ from: ann })])
  })

  it('variants: from an invited address — its unsent invitation email no longer names the interview', async () => {
    const guest = `Guest.${testId('g')}@Acme.io` // typed with capitals; the invitation and its email hold it in lower case
    const inviteMail = () => env.DB.prepare("SELECT status, template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'team_invite'")
      .bind(guest.toLowerCase()).all<{ status: string; template_data: string }>().then((r) => r.results)
    providerDown()
    const first = await scheduled({ interviewer_email: guest })
    const second = await scheduled({ interviewer_email: guest }) // the invitation is still good: no second email
    providerUp()
    const [pending] = await inviteMail()
    expect(pending.status).toBe('pending')
    expect(JSON.parse(pending.template_data).interview).toMatchObject({ interviewId: first, candidateName: 'Dana Cho' })

    // The email names the first interview: a change of the second leaves it whole.
    expect((await assign(second, ben)).status).toBe(200)
    expect(await inviteMail()).toEqual([pending])

    expect((await assign(first, ben)).status).toBe(200)
    const [after] = await inviteMail()
    expect(after.status).toBe('pending')
    const { interview, ...rest } = JSON.parse(pending.template_data)
    expect(interview).toBeDefined()
    expect(JSON.parse(after.template_data)).toEqual(rest)
    // The invitation itself stays: they can still join the team.
    expect(await env.DB.prepare('SELECT revoked_at, accepted_at FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, guest.toLowerCase()).first())
      .toEqual({ revoked_at: null, accepted_at: null })
    expect(await interviewRow(first)).toEqual({ interviewer_id: ben, interviewer_email: null, status: 'scheduled' })
    expect((await assignedRows(first)).map((r) => (r as { detail: string }).detail)).toEqual([JSON.stringify({ from: guest })])

    // They join with the link, and neither interview becomes theirs: the address no longer runs them.
    const link = JSON.parse(after.template_data).inviteUrl as string
    const joined = await call('POST', '/api/auth/accept-invite', { token: link.split('/invite/')[1], name: 'Gus Guest', password: 'correct horse battery' }, null)
    expect(joined.status).toBe(201)
    expect((await call('GET', '/api/interviews', undefined, joined.body.data.token)).body.data.items).toEqual([])
  })

  it('variants: a recruiter or an admin can be the interviewer (C14)', async () => {
    const one = await scheduled()
    const byRecruiter = await assign(one, adminId)
    expect(byRecruiter.status).toBe(200)
    expect(byRecruiter.body.data.interviewer_name).toBe('Ada Admin')
    const two = await scheduled()
    const byAdmin = await assign(two, recruiterId, admin)
    expect(byAdmin.status).toBe(200)
    expect(byAdmin.body.data.interviewer_name).toBe('Test Recruiter')
    expect((await assignedRows(two)).map((r) => (r as { actor_id: string }).actor_id)).toEqual([adminId])
    expect((await mails(two, emailOf(recruiterId))).map((m) => m.email_type)).toEqual(['interview_reminder', 'magic_link'])
  })

  it('boundaries: under 24 hours ahead there is the link and no reminder', async () => {
    const id = await scheduled({ scheduled_at: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() })
    expect((await assign(id, ben)).status).toBe(200)
    expect((await mails(id, emailOf(ben))).map((m) => m.email_type)).toEqual(['magic_link'])
  })

  it('the same interviewer again is 200 and queues nothing', async () => {
    const id = await scheduled({ interviewer_id: ann })
    const before = await snapshot()
    const res = await assign(id, ann)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ id, interviewer_id: ann, interviewer_name: 'Ann Interviewer' })
    expect(await snapshot()).toEqual(before)
  })

  it('the new interviewer can open the candidate at once; the one before cannot', async () => {
    const id = await scheduled({ interviewer_id: ann })
    const open = async (who: string) => (await call('GET', `/api/candidates/${candidateId}`, undefined, await tokenFor(who, 'interviewer'))).status
    expect(await open(ann)).toBe(200)
    expect(await open(ben)).toBe(403)
    expect((await assign(id, ben)).status).toBe(200)
    expect(await open(ben)).toBe(200)
    expect(await open(ann)).toBe(403)
  })

  it('invalid: an id of another company, a removed member, an unknown id, "" and 5 are 422; nothing changes', async () => {
    const id = await scheduled({ interviewer_id: ann })
    const foreign = await seedCompanyAndRecruiter(env.DB)
    const gone = await seedUser(env.DB, companyId, 'interviewer', { status: 'removed' })
    await refused(() => assign(id, foreign.recruiterId), 422, { field: 'interviewer_id', message: NOT_ON_TEAM })
    await refused(() => assign(id, gone), 422, { field: 'interviewer_id', message: REMOVED })
    await refused(() => assign(id, testId('nobody')), 422, { field: 'interviewer_id', message: NOT_ON_TEAM })
    await refused(() => assign(id, ''), 422, { field: 'interviewer_id' })
    await refused(() => assign(id, 5), 422, { field: 'interviewer_id' })
    await refused(() => assign(id, 'x'.repeat(65)), 422, { field: 'interviewer_id' })
    expect(await interviewRow(id)).toEqual({ interviewer_id: ann, interviewer_email: null, status: 'scheduled' })
  })

  it('invalid: the candidate\'s own account as interviewer is 422 — their address in any case, or the one the invitation went to', async () => {
    const twin = await seedUser(env.DB, companyId, 'interviewer', { email: candidateEmail.toLowerCase() })
    const id = await scheduled({ interviewer_id: ann })
    await refused(() => assign(id, twin), 422, { field: 'interviewer_id', message: IS_CANDIDATE })

    const otherAddress = `alt.${testId('a')}@acme.io`
    const holder = await seedUser(env.DB, companyId, 'interviewer', { email: otherAddress })
    const invitedThere = await scheduled({ interviewer_id: ann, candidate_email_override: otherAddress })
    await refused(() => assign(invitedThere, holder), 422, { field: 'interviewer_id', message: IS_CANDIDATE })
  })

  it('invalid: interviewer_id with status, or with meeting_notes, is 422; nothing changes', async () => {
    const id = await scheduled({ interviewer_id: ann })
    for (const extra of [{ status: 'completed' }, { meeting_notes: 'New notes' }]) {
      await refused(() => call('PATCH', `/api/interviews/${id}`, { interviewer_id: ben, ...extra }), 422, { field: 'interviewer_id' })
    }
  })

  it('error: a cancelled and a completed interview are 409; another company\'s interview is 404; an interviewer is 403; no token is 401', async () => {
    const cancelled = await scheduled({ interviewer_id: ann })
    expect((await call('POST', `/api/interviews/${cancelled}/cancel`)).status).toBe(200)
    await refused(() => assign(cancelled, ben), 409, /^This interview is cancelled and cannot be changed\.$/)
    const done = await scheduled({ interviewer_id: ann })
    await env.DB.prepare("UPDATE interviews SET status = 'completed' WHERE id = ?").bind(done).run()
    await refused(() => assign(done, ben), 409, /^This interview is over and cannot be changed\.$/)

    const live = await scheduled({ interviewer_id: ann })
    const foreign = await seedCompanyAndRecruiter(env.DB)
    await refused(async () => assign(live, foreign.recruiterId, await tokenFor(foreign.recruiterId, 'recruiter', foreign.companyId)), 404, /^Interview not found$/)
    await refused(async () => assign(live, ben, await tokenFor(ann, 'interviewer')), 403, /^Forbidden: insufficient permissions$/)
    await refused(() => assign(live, ben, null), 401, /Missing authorization token/)
  })

  it('two different interviewers named at the same moment: one wins, the other is 409, and one link is queued', async () => {
    const cal = await seedUser(env.DB, companyId, 'interviewer', { name: 'Cal Interviewer' })
    const id = await scheduled({ interviewer_id: ann })
    const lost = await assign(id, ben, recruiter, racing(async () => { expect((await assign(id, cal, admin)).status).toBe(200) }))
    expect(lost.status).toBe(409)
    expect(lost.body).toMatchObject({ success: false, error: STATE_CHANGED })
    expect(await interviewRow(id)).toEqual({ interviewer_id: cal, interviewer_email: null, status: 'scheduled' })
    expect(await assignedRows(id)).toEqual([
      { actor_id: adminId, target_type: 'interview', target_id: id, candidate_id: candidateId, job_id: jobId, detail: JSON.stringify({ from: ann }) },
    ])
    const links = (await mails(id)).filter((m) => m.email_type === 'magic_link' && m.recipient_email !== emailOf(ann))
    expect(links.map((m) => m.recipient_email)).toEqual([emailOf(cal)])
  })

  it('a member removed between the read and the write is not made the interviewer: 409, nothing written', async () => {
    const id = await scheduled({ interviewer_id: ann })
    const res = await assign(id, ben, recruiter, racing(async () => {
      expect((await call('POST', `/api/team/members/${ben}/remove`, undefined, admin)).status).toBe(200)
    }))
    expect(res.status).toBe(409)
    expect(res.body.error).toBe(STATE_CHANGED)
    expect(await interviewRow(id)).toEqual({ interviewer_id: ann, interviewer_email: null, status: 'scheduled' })
    expect(await assignedRows(id)).toEqual([])
    expect(await mails(id, emailOf(ben))).toEqual([])
  })

  it('the notes of the recruiter never reach a candidate\'s email after a change of interviewer (SYN-071)', async () => {
    const id = await scheduled({ interviewer_id: ann, meeting_notes: NOTES })
    const toCandidate = await mails(id, candidateEmail)
    expect(toCandidate).toHaveLength(2)
    expect((await assign(id, ben)).status).toBe(200)

    const [, link] = await mails(id, emailOf(ben))
    expect(JSON.parse(link.template_data).recruiterNotes).toBe(NOTES)
    // The candidate is sent nothing new, and nothing they were sent carries the notes.
    const after = await mails(id, candidateEmail)
    expect(after).toHaveLength(2)
    for (const m of after) expect(m.template_data, m.email_type).not.toContain('2021 gap')
  })
})

// TESTING.md §3: happy and variants = interview-scheduling.test.ts; this adds the invalid input of a removed member, by
// id and by address (any case); boundaries and empty are N/A (one refusal, no range); error contract = the 422 and nothing written.
describe('POST /api/interviews — a removed member', () => {
  it('a removed member by id and by address is 422, and no interview and no invitation is made', async () => {
    const goneEmail = `gone.${testId('g')}@acme.io`
    const gone = await seedUser(env.DB, companyId, 'interviewer', { status: 'removed', email: goneEmail })
    const schedule = (over: Record<string, unknown>) =>
      call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, scheduled_at: FUTURE, ...over })
    await refused(() => schedule({ interviewer_id: gone }), 422, { field: 'interviewer_id', message: REMOVED })
    await refused(() => schedule({ interviewer_email: goneEmail.toUpperCase() }), 422, { field: 'interviewer_email', message: REMOVED })
    expect((await snapshot()).interviews).toEqual([])
    expect((await snapshot()).invitations).toEqual([])
  })
})
