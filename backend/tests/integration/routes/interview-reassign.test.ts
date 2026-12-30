import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { hash } from 'bcryptjs'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import type { Env } from '../../../src/types/bindings'
import type { Role } from '../../../src/types/auth'
import { processEmailQueue } from '../../../src/services/email/queue'
import { racing } from '../../setup/racing'
import { seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, insertQueuedEmail, signTestToken, authHeader, testId } from '../../setup/factories'

/**
 * SYN-166. A removal leaves its member's scheduled interviews with no interviewer. `PATCH /api/interviews/:id
 * { interviewer_id }` names a new one for a scheduled interview: one batch, the `interviewer_assigned` audit row
 * and one conditional UPDATE, then the emails after the response. And `POST /api/interviews` refuses a removed member.
 */
const FUTURE = '2030-06-12T21:00:00.000Z'
const LATER = '2030-06-19T15:30:00.000Z'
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

type Mail = { id: string; recipient_email: string; email_type: string; status: string; last_error: string | null; template_data: string; scheduled_for: string }
/** The emails of one interview (found by `interviewId` in their data), to one address or to anyone. */
const mails = (interviewId: string, to?: string) =>
  env.DB.prepare(
    `SELECT id, recipient_email, email_type, status, last_error, template_data, scheduled_for FROM email_queue
      WHERE CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.interviewId') END = ?
        AND (?2 IS NULL OR recipient_email = ?2) ORDER BY recipient_email, email_type`,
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

  it('PATCH { status: "scheduled" } on a completed interview keeps an active interviewer and clears a removed one', async () => {
    const kept = await scheduled({ interviewer_id: ann })
    const lost = await scheduled({ interviewer_id: ben })
    for (const id of [kept, lost]) expect((await call('PATCH', `/api/interviews/${id}`, { status: 'completed' })).status).toBe(200)
    expect((await call('POST', `/api/team/members/${ben}/remove`, undefined, admin)).status).toBe(200)
    // The removal only unassigns interviews that are still scheduled, so the completed one still names Ben.
    expect(await interviewRow(lost)).toMatchObject({ interviewer_id: ben, status: 'completed' })

    const reopened = await call('PATCH', `/api/interviews/${lost}`, { status: 'scheduled' })
    expect(reopened.status).toBe(200)
    expect(reopened.body.data).toMatchObject({ status: 'scheduled', interviewer_id: null })
    expect(await interviewRow(lost)).toEqual({ interviewer_id: null, interviewer_email: null, status: 'scheduled' })
    const shown = await call('GET', '/api/interviews')
    expect(shown.body.data.items.find((i: any) => i.id === lost).interviewer_name).toBeNull()

    expect((await call('PATCH', `/api/interviews/${kept}`, { status: 'scheduled' })).status).toBe(200)
    expect(await interviewRow(kept)).toEqual({ interviewer_id: ann, interviewer_email: null, status: 'scheduled' })
  })

  it('the unsent emails to the member before for another interview they still run are left alone', async () => {
    providerDown()
    const changed = await scheduled({ interviewer_id: ann })
    const kept = await scheduled({ interviewer_id: ann })
    providerUp()
    const stillTheirs = await mails(kept, emailOf(ann))
    expect(stillTheirs.map((m) => [m.email_type, m.status])).toEqual([['interview_reminder', 'pending'], ['magic_link', 'pending']])

    expect((await assign(changed, ben)).status).toBe(200)
    expect((await mails(changed, emailOf(ann))).map((m) => m.status)).toEqual(['skipped', 'skipped'])
    expect(await mails(kept, emailOf(ann))).toEqual(stillTheirs)
  })

  it('error contract: a failure of the email work after the response is reported; the answer is 200 and the change stands', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const id = await scheduled({ interviewer_id: ann })
    // A provider nobody implements makes the drain throw, after the new interviewer's emails are queued.
    const res = await assign(id, ben, recruiter, { EMAIL_PROVIDER: 'carrier-pigeon' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ id, interviewer_id: ben })
    expect(await interviewRow(id)).toEqual({ interviewer_id: ben, interviewer_email: null, status: 'scheduled' })
    expect(await assignedRows(id)).toHaveLength(1)
    expect((await mails(id, emailOf(ben))).map((m) => [m.email_type, m.status])).toEqual([['interview_reminder', 'pending'], ['magic_link', 'pending']])
    const reported = errorSpy.mock.calls.flatMap((c: unknown[]) => { try { return [JSON.parse(String(c[0]))] } catch { return [] } })
      .filter((line: { level?: string }) => line.level === 'error')
    expect(reported).toEqual([expect.objectContaining({
      where: 'fetch', method: 'PATCH', companyId, doing: 'queueing the emails of a new interviewer', interviewId: id,
    })])
    errorSpy.mockRestore()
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

const drain = () => processEmailQueue(env as unknown as Env)
/** Due now, and first in the drain's order. */
const due = (rowId: string) => env.DB.prepare("UPDATE email_queue SET scheduled_for = '2000-01-01T00:00:00.000Z' WHERE id = ?").bind(rowId).run()
const rowOf = (rowId: string) => env.DB.prepare('SELECT status, last_error FROM email_queue WHERE id = ?').bind(rowId).first<{ status: string; last_error: string | null }>()

/**
 * The skips at the moment of a change find the emails of "the one before" by the address the member has THEN. A
 * reminder waits a day, a link can be queued just after the skip: such an email went out to someone who no longer runs
 * the interview, with the candidate's name and the recruiter's notes. So, when it is due, an email marked as the
 * interviewer's (`magic_link`, or `recipientRole: 'interviewer'`) goes out only to whoever runs the interview then.
 */
// TESTING.md §3: happy = the current interviewer's emails go out; variants = a member by id and an address still invited;
// boundaries = an email queued after the change (the late link); invalid input = data that is not JSON; empty = N/A (a
// drain with nothing due is queue.test.ts); error contract = the skipped rows and their reason, nothing sent.
describe('send time — an interviewer\'s email goes only to whoever runs the interview', () => {
  /** The sends handed to the provider for an address. */
  const sentTo = (address: string) =>
    (fetchSpy.mock.calls as unknown as [unknown, RequestInit | undefined][]).filter(([, init]) => String(init?.body ?? '').includes(address)).length
  /** A confirmed change of a member's sign-in address (SYN-091). */
  const moveAddress = (userId: string, address: string) => env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(address, userId).run()
  const reminderOf = async (id: string, to: string) => (await mails(id, to)).find((m) => m.email_type === 'interview_reminder')!

  it('a reminder to the old address of a member who changed address and was then removed is skipped when due; nothing is sent', async () => {
    const id = await scheduled({ interviewer_id: ann })
    const reminder = await reminderOf(id, emailOf(ann))
    await moveAddress(ann, `ann.${testId('n')}@acme.io`)
    expect((await call('POST', `/api/team/members/${ann}/remove`, undefined, admin)).status).toBe(200)
    expect((await rowOf(reminder.id))!.status).toBe('pending') // the removal looked for the address Ann has now

    await due(reminder.id)
    fetchSpy.mockClear()
    await drain()
    expect(await rowOf(reminder.id)).toEqual({ status: 'skipped', last_error: NEW_INTERVIEWER })
    expect(sentTo(emailOf(ann))).toBe(0)
  })

  it('a reminder to the old address of a member who changed address and was then replaced is skipped when due; nothing is sent', async () => {
    const id = await scheduled({ interviewer_id: ann })
    const reminder = await reminderOf(id, emailOf(ann))
    await moveAddress(ann, `ann.${testId('n')}@acme.io`)
    expect((await assign(id, ben)).status).toBe(200)
    expect((await rowOf(reminder.id))!.status).toBe('pending')

    await due(reminder.id)
    fetchSpy.mockClear()
    await drain()
    expect(await rowOf(reminder.id)).toEqual({ status: 'skipped', last_error: NEW_INTERVIEWER })
    expect(sentTo(emailOf(ann))).toBe(0)
  })

  it('boundaries: a link queued to Ben after Ben was replaced (a late waitUntil) is skipped when due; nothing is sent', async () => {
    const cal = await seedUser(env.DB, companyId, 'interviewer', { name: 'Cal Interviewer' })
    const id = await scheduled({ interviewer_id: ann })
    expect((await assign(id, ben)).status).toBe(200)
    expect((await assign(id, cal)).status).toBe(200)
    const late = await insertQueuedEmail(env.DB, {
      recipient_email: emailOf(ben), email_type: 'magic_link', company_id: companyId, scheduled_for: '2000-01-01T00:00:00.000Z',
      template_data: JSON.stringify({
        interviewId: id, interviewerName: 'Ben Interviewer', candidateName: 'Dana Cho', jobTitle: 'Data Engineer', scheduledAt: FUTURE,
        timeZone: 'UTC', durationMinutes: 60, recruiterNotes: NOTES, frontendUrl: 'https://app.example.com',
      }),
    })
    fetchSpy.mockClear()
    await drain()
    expect(await rowOf(late)).toEqual({ status: 'skipped', last_error: NEW_INTERVIEWER })
    expect(sentTo(emailOf(ben))).toBe(0)
  })

  it('happy: the current interviewer\'s link and reminder still go out; so does an "Interview moved" email to an address still invited', async () => {
    providerDown()
    const id = await scheduled({ interviewer_id: ann })
    providerUp()
    const ofAnn = await mails(id, emailOf(ann))
    expect(ofAnn.map((m) => [m.email_type, m.status])).toEqual([['interview_reminder', 'pending'], ['magic_link', 'pending']])
    for (const m of ofAnn) await due(m.id)
    fetchSpy.mockClear()
    await drain()
    for (const m of ofAnn) expect((await rowOf(m.id))!.status, m.email_type).toBe('sent')
    expect(sentTo(emailOf(ann))).toBe(2)

    // The only interviewer-marked email that goes to an invited address: "Interview moved" (SYN-110).
    const guest = `Guest.${testId('g')}@Acme.io`
    providerDown()
    const invited = await scheduled({ interviewer_email: guest })
    expect((await call('POST', `/api/interviews/${invited}/reschedule`, { scheduled_at: LATER })).status).toBe(200)
    providerUp()
    const moved = (await mails(invited, guest)).find((m) => m.email_type === 'interview_rescheduled')!
    expect(JSON.parse(moved.template_data).recipientRole).toBe('interviewer')
    await due(moved.id)
    await drain()
    expect((await rowOf(moved.id))!.status).toBe('sent')
  })

  it('variants: the candidate\'s invitation and reminder still go out when the member who runs the interview has the candidate\'s address and is removed or replaced', async () => {
    const cal = await seedUser(env.DB, companyId, 'interviewer', { name: 'Cal Interviewer' })
    // The candidate's own address, in the lower case a member's address has; and an address the invitation went to instead.
    const own = candidateEmail.toLowerCase()
    await env.DB.prepare('UPDATE candidates SET email = ? WHERE id = ?').bind(own, candidateId).run()
    const override = `invite.${testId('o')}@acme.io`
    providerDown()
    const removedCase = await scheduled({ interviewer_id: ann })
    const replacedCase = await scheduled({ interviewer_id: ben, candidate_email_override: override })
    providerUp()
    // Then each member takes that address (SYN-091 lets them: a candidate is not a user).
    await moveAddress(ann, own)
    await moveAddress(ben, override)
    expect((await call('POST', `/api/team/members/${ann}/remove`, undefined, admin)).status).toBe(200)
    expect((await assign(replacedCase, cal)).status).toBe(200)

    const toCandidate = [...await mails(removedCase, own), ...await mails(replacedCase, override)]
    expect(toCandidate.map((m) => [m.email_type, m.status])).toEqual([
      ['interview_reminder', 'pending'], ['interview_scheduled', 'pending'], ['interview_reminder', 'pending'], ['interview_scheduled', 'pending'],
    ])
    for (const m of toCandidate) await due(m.id)
    await drain()
    for (const m of toCandidate) expect((await rowOf(m.id))!.status, `${m.email_type} to ${m.recipient_email}`).toBe('sent')
  })

  it('invalid: a row whose data is not JSON breaks neither a change of interviewer nor the drain', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {}) // the drain reports the broken row
    const id = await scheduled({ interviewer_id: ann })
    const broken = await insertQueuedEmail(env.DB, {
      recipient_email: emailOf(ann), email_type: 'magic_link', company_id: companyId, template_data: 'not json {', scheduled_for: '2030-01-01T00:00:00.000Z',
    })
    expect((await assign(id, ben)).status).toBe(200)
    expect((await rowOf(broken))!.status).toBe('pending')

    const benReminder = await reminderOf(id, emailOf(ben))
    await due(broken)
    await due(benReminder.id)
    await drain()
    expect(await rowOf(broken)).toEqual({ status: 'failed', last_error: 'Corrupt template_data JSON' })
    expect((await rowOf(benReminder.id))!.status).toBe('sent')
    errorSpy.mockRestore()
  })
})

/**
 * An interviewer who still runs an interview and confirms a new sign-in address (SYN-091): the link, reminder and
 * "Interview moved" queued to the old address would be skipped when due (the check above), so the confirm moves them.
 */
// TESTING.md §3: happy = the link and reminder move and go out; variants = the candidate's emails, and an interviewer's
// email of another type, stay; boundaries and invalid input = the confirm's own (account.test.ts); empty = N/A; error
// contract = a confirm that loses its claim (410) or fails on the address (409) moves nothing.
describe('a confirmed address change — the interviewer\'s unsent emails follow it', () => {
  const PASSWORD = 'interviewer pass 123'
  let ivy: string
  beforeEach(async () => { ivy = await seedUser(env.DB, companyId, 'interviewer', { name: 'Ivy Interviewer', passwordHash: await hash(PASSWORD, 4) }) })
  /** Asks for the change as Ivy, with her password; the token of the link emailed to the new address. */
  async function linkTo(to: string) {
    expect((await call('POST', '/api/auth/email-change', { email: to, password: PASSWORD }, await tokenFor(ivy, 'interviewer'))).status).toBe(200)
    const row = await env.DB.prepare("SELECT template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'email_change' ORDER BY rowid DESC LIMIT 1")
      .bind(to).first<{ template_data: string }>()
    return (JSON.parse(row!.template_data).confirmUrl as string).split('/confirm-email/')[1]
  }
  const confirm = (token: string, over: Partial<Env> = {}) => call('POST', '/api/auth/email-change/confirm', { token }, null, over)
  /** An interview Ivy runs, its link and reminder still pending at her address. */
  async function ivysInterview() {
    providerDown()
    const id = await scheduled({ interviewer_id: ivy })
    providerUp()
    const pending = await mails(id, emailOf(ivy))
    expect(pending.map((m) => [m.email_type, m.status])).toEqual([['interview_reminder', 'pending'], ['magic_link', 'pending']])
    return { id, pending }
  }

  it('happy: the link and the reminder move to the new address and, when due, go out to it', async () => {
    const { id, pending } = await ivysInterview()
    const to = `ivy.${testId('n')}@acme.io`
    expect((await confirm(await linkTo(to))).status).toBe(200)

    expect(await mails(id, emailOf(ivy))).toEqual([])
    const moved = await mails(id, to)
    expect(moved.map((m) => [m.id, m.email_type, m.status])).toEqual(pending.map((m) => [m.id, m.email_type, 'pending']))
    for (const m of moved) await due(m.id)
    await drain()
    for (const m of moved) expect(await rowOf(m.id), m.email_type).toEqual({ status: 'sent', last_error: null })
  })

  it('variants: the candidate\'s emails to the same old address, and an interviewer\'s email of another type, stay', async () => {
    // A candidate who shares Ivy's address, in an interview that Ann runs.
    providerDown()
    const theirs = await scheduled({ interviewer_id: ann, candidate_email_override: emailOf(ivy) })
    providerUp()
    // Marked as the interviewer's, but not of the emails that name an interview's time.
    await insertQueuedEmail(env.DB, {
      recipient_email: emailOf(ivy), email_type: 'interview_cancelled', company_id: companyId, scheduled_for: '2030-01-01T00:00:00.000Z',
      template_data: JSON.stringify({ interviewId: theirs, recipientRole: 'interviewer', recipientName: 'Ivy Interviewer', scheduledAt: FUTURE }),
    })
    const atOldAddress = await mails(theirs, emailOf(ivy))
    expect(atOldAddress.map((m) => m.email_type)).toEqual(['interview_cancelled', 'interview_reminder', 'interview_scheduled'])

    expect((await confirm(await linkTo(`ivy.${testId('n')}@acme.io`))).status).toBe(200)
    expect(await mails(theirs, emailOf(ivy))).toEqual(atOldAddress)
  })

  it('error contract: a confirm that loses its claim (410) or fails on the address (409) moves nothing', async () => {
    const { id, pending } = await ivysInterview()
    const lost = `ivy.${testId('n')}@acme.io`
    const lostToken = await linkTo(lost)
    // The link is used by another request between this one's read and its batch.
    const res = await confirm(lostToken, racing(async () => {
      await env.DB.prepare('UPDATE email_changes SET used_at = ? WHERE user_id = ?').bind(new Date().toISOString(), ivy).run()
    }))
    expect(res.status).toBe(410)
    expect(await mails(id, emailOf(ivy))).toEqual(pending)

    const taken = `ivy.${testId('n')}@acme.io`
    const takenToken = await linkTo(taken)
    await seedUser(env.DB, companyId, 'interviewer', { email: taken }) // the address gets an account meanwhile
    expect((await confirm(takenToken)).status).toBe(409)
    expect(await mails(id, emailOf(ivy))).toEqual(pending)
    expect(await mails(id, taken)).toEqual([])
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

  // The removal lands after the route read the member as active, just before the interview is inserted
  // (the insert is a single statement, not a batch, so `racing()` does not reach it).
  const removedBeforeInsert = (member: string): Partial<Env> => ({
    DB: new Proxy(env.DB, {
      get(target, prop) {
        if (prop !== 'prepare') { const v = Reflect.get(target, prop); return typeof v === 'function' ? v.bind(target) : v }
        return (sql: string) => {
          const stmt = target.prepare(sql)
          if (!sql.includes('INSERT INTO interviews')) return stmt
          return {
            bind: (...args: unknown[]) => {
              const bound = stmt.bind(...args)
              return { run: async () => { expect((await call('POST', `/api/team/members/${member}/remove`, undefined, admin)).status).toBe(200); return bound.run() } }
            },
          }
        }
      },
    }),
  }) as Partial<Env>

  it('a member removed between the route\'s read and the insert is 422 on the field used, and no interview, audit row, email or stage change is written', async () => {
    const candidateState = () => env.DB.prepare('SELECT * FROM candidates WHERE id = ?').bind(candidateId).first()
    const aboutCandidate = async () => ({
      interviews: (await snapshot()).interviews,
      audit: await env.DB.prepare('SELECT id FROM audit_log WHERE candidate_id = ?').bind(candidateId).all().then((r) => r.results),
      emails: await env.DB.prepare('SELECT id FROM email_queue WHERE recipient_email = ? OR template_data LIKE ?').bind(candidateEmail, `%${candidateId}%`).all().then((r) => r.results),
    })
    const queued = () => env.DB.prepare('SELECT id, email_type, recipient_email FROM email_queue WHERE company_id = ? ORDER BY id').bind(companyId).all().then((r) => r.results)
    const state = await candidateState()
    const nothing = await aboutCandidate()
    const body = { candidate_id: candidateId, job_id: jobId, scheduled_at: FUTURE }
    const mate = await seedUser(env.DB, companyId, 'interviewer', { name: 'Mia Mate' })
    const other = await seedUser(env.DB, companyId, 'interviewer', { name: 'Omar Other' })
    const address = emailOf(other)
    await env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(address, other).run()
    const cases: [string, Record<string, string>, string][] = [
      ['interviewer_id', { interviewer_id: mate }, mate],
      ['interviewer_email', { interviewer_email: address }, other],
    ]
    for (const [field, who, member] of cases) {
      const queuedBefore = await queued()
      const res = await call('POST', '/api/interviews', { ...body, ...who }, recruiter, removedBeforeInsert(member))
      expect(res.status).toBe(422)
      expect(res.body).toMatchObject({ success: false, data: null, error: 'Validation failed' })
      expect(res.body.details!.fieldErrors[field]).toEqual([REMOVED])
      expect(await aboutCandidate()).toEqual(nothing)
      expect(await candidateState()).toEqual(state)
      // The removal inside the request queues its own notice to the member; nothing else (no magic_link, no reminder) is added.
      const memberAddress = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(member).first<{ email: string }>().then((r) => r!.email)
      const added = (await queued()).filter((row) => !queuedBefore.some((b) => b.id === row.id))
      expect(added, 'the request queues no email but the removal\'s own notice to the member').toEqual(
        added.map(() => ({ id: expect.any(String), email_type: 'team_change', recipient_email: memberAddress })))
      expect(added.length).toBeLessThanOrEqual(1)
    }
  })
})
