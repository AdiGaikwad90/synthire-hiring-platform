import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { processEmailQueue } from '../../../src/services/email/queue'
import { createFeedback } from '../../../src/db/queries/interviews'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader, insertCandidate, seedUser, insertQueuedEmail } from '../../setup/factories'

/**
 * SYN-110 — an interview could not be cancelled or moved: the only way out was
 * to delete the candidate. And its 24-hour reminders went out even after the
 * feedback was in (F-16). Now a recruiter cancels or reschedules it, both
 * people are told, and the queue sends a reminder only while the interview is
 * still scheduled at the time the reminder names.
 */

let token: string
let companyId: string
let jobId: string
let candidateId: string
let interviewerId: string
let fetchSpy: ReturnType<typeof vi.spyOn>

const PARSED = (id: string) => `${id}@parsed.example.com`
const INVITED = (id: string) => `${id}@invited.example.com`
const interviewerEmail = () => `${interviewerId}@test.local`
const FUTURE = '2030-06-12T21:00:00.000Z'
const LATER = '2030-06-19T15:30:00.000Z'

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  jobId = (await createJob(env.DB, makeJobData(s.companyId, s.recruiterId, { title: 'Data Engineer' }))).id
  candidateId = await insertCandidate(env.DB, s.companyId, jobId, 'Dana Cho')
  await env.DB.prepare('UPDATE candidates SET email = ? WHERE id = ?').bind(PARSED(candidateId), candidateId).run()
  interviewerId = await seedUser(env.DB, companyId, 'interviewer')
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
  // Every route here drains the email queue in waitUntil — a test must never send real email.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})

afterEach(() => fetchSpy.mockRestore())

async function call(method: string, path: string, body?: unknown, t = token) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...authHeader(t), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

/** An interview made the way the app makes one, with the invitation sent to another address. */
async function scheduled(over: Record<string, unknown> = {}): Promise<string> {
  const res = await call('POST', '/api/interviews', {
    candidate_id: candidateId, job_id: jobId, interviewer_id: interviewerId,
    scheduled_at: FUTURE, timezone: 'America/Los_Angeles', duration_minutes: 45,
    candidate_email_override: INVITED(candidateId), ...over,
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { data: { id: string } }).data.id
}

const interview = (id: string) => env.DB.prepare('SELECT status, scheduled_at, timezone, duration_minutes, candidate_email FROM interviews WHERE id = ?')
  .bind(id).first<{ status: string; scheduled_at: string; timezone: string | null; duration_minutes: number; candidate_email: string | null }>()
const queued = (id: string, type: string) => env.DB.prepare(
  `SELECT recipient_email, template_data, scheduled_for FROM email_queue
    WHERE email_type = ? AND json_extract(template_data, '$.interviewId') = ? ORDER BY recipient_email`,
).bind(type, id).all<{ recipient_email: string; template_data: string; scheduled_for: string }>().then((r) => r.results)
const recipients = async (id: string, type: string) => (await queued(id, type)).map((r) => r.recipient_email)

describe('POST /api/interviews — remembers where the invitation went', () => {
  it('stores the address the candidate was invited at', async () => {
    expect((await interview(await scheduled()))?.candidate_email).toBe(INVITED(candidateId))
  })

  it('stores the candidate\'s own address when there is no override', async () => {
    expect((await interview(await scheduled({ candidate_email_override: undefined })))?.candidate_email).toBe(PARSED(candidateId))
  })
})

describe('POST /api/interviews/:id/cancel', () => {
  it('cancels a scheduled interview and tells the candidate and the interviewer', async () => {
    const id = await scheduled()
    const res = await call('POST', `/api/interviews/${id}/cancel`)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { status: string } }).data.status).toBe('cancelled')
    expect((await interview(id))?.status).toBe('cancelled')
    // The candidate at the address the invitation went to, not the parsed one.
    expect(await recipients(id, 'interview_cancelled')).toEqual([INVITED(candidateId), interviewerEmail()].sort())
  })

  it('tells an interviewer who is still only invited, at the invited address', async () => {
    const id = await scheduled({ interviewer_id: undefined, interviewer_email: 'guest@outside.example.com' })
    await call('POST', `/api/interviews/${id}/cancel`)
    expect(await recipients(id, 'interview_cancelled')).toContain('guest@outside.example.com')
  })

  it('refuses an interview that is already cancelled or completed (409), and emails nobody', async () => {
    const cancelled = await scheduled()
    await call('POST', `/api/interviews/${cancelled}/cancel`)
    expect((await call('POST', `/api/interviews/${cancelled}/cancel`)).status).toBe(409)
    expect(await recipients(cancelled, 'interview_cancelled')).toHaveLength(2)

    const done = await scheduled()
    await env.DB.prepare(`UPDATE interviews SET status = 'completed' WHERE id = ?`).bind(done).run()
    expect((await call('POST', `/api/interviews/${done}/cancel`)).status).toBe(409)
    expect(await recipients(done, 'interview_cancelled')).toEqual([])
  })

  it('cancels once when two cancels arrive together', async () => {
    const id = await scheduled()
    const statuses = (await Promise.all([call('POST', `/api/interviews/${id}/cancel`), call('POST', `/api/interviews/${id}/cancel`)]))
      .map((r) => r.status).sort()
    expect(statuses).toEqual([200, 409])
    expect(await recipients(id, 'interview_cancelled')).toHaveLength(2)
  })

  it('answers 404 for another company\'s interview and an unknown id, and changes nothing', async () => {
    const id = await scheduled()
    const other = await seedCompanyAndRecruiter(env.DB)
    const theirs = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await call('POST', `/api/interviews/${id}/cancel`, undefined, theirs)).status).toBe(404)
    expect((await interview(id))?.status).toBe('scheduled')
    expect((await call('POST', '/api/interviews/no-such-id/cancel')).status).toBe(404)
  })
})

describe('POST /api/interviews/:id/reschedule', () => {
  it('moves the interview and tells both people the old and the new time', async () => {
    const id = await scheduled()
    const res = await call('POST', `/api/interviews/${id}/reschedule`, { scheduled_at: LATER, timezone: 'Asia/Kolkata', duration_minutes: 60 })
    expect(res.status).toBe(200)
    expect(await interview(id)).toMatchObject({ status: 'scheduled', scheduled_at: LATER, timezone: 'Asia/Kolkata', duration_minutes: 60 })
    const sent = await queued(id, 'interview_rescheduled')
    expect(sent.map((r) => r.recipient_email)).toEqual([INVITED(candidateId), interviewerEmail()].sort())
    for (const r of sent) {
      expect(JSON.parse(r.template_data)).toMatchObject({ scheduledAt: LATER, previousScheduledAt: FUTURE, timeZone: 'Asia/Kolkata', durationMinutes: 60 })
    }
  })

  it('keeps the zone and the length when only the time changes', async () => {
    const id = await scheduled()
    await call('POST', `/api/interviews/${id}/reschedule`, { scheduled_at: LATER })
    expect(await interview(id)).toMatchObject({ scheduled_at: LATER, timezone: 'America/Los_Angeles', duration_minutes: 45 })
  })

  it('queues reminders for the new time', async () => {
    const id = await scheduled()
    await call('POST', `/api/interviews/${id}/reschedule`, { scheduled_at: LATER })
    const forNewTime = (await queued(id, 'interview_reminder')).filter((r) => JSON.parse(r.template_data).scheduledAt === LATER)
    expect(forNewTime).toHaveLength(2)
    for (const r of forNewTime) expect(Date.parse(r.scheduled_for)).toBe(Date.parse(LATER) - 24 * 60 * 60 * 1000)
  })

  it.each([
    ['a time in the past', { scheduled_at: '2020-01-01T10:00:00.000Z' }, 'scheduled_at'],
    ['no time', {}, 'scheduled_at'],
    ['an unknown zone', { scheduled_at: LATER, timezone: 'Mars/Olympus' }, 'timezone'],
    ['a length out of range', { scheduled_at: LATER, duration_minutes: 5 }, 'duration_minutes'],
  ])('refuses %s (422), and changes nothing', async (_name, body, field) => {
    const id = await scheduled()
    const res = await call('POST', `/api/interviews/${id}/reschedule`, body)
    expect(res.status).toBe(422)
    expect(((await res.json()) as { details: { fieldErrors: Record<string, unknown> } }).details.fieldErrors[field]).toBeDefined()
    expect((await interview(id))?.scheduled_at).toBe(FUTURE)
    expect(await recipients(id, 'interview_rescheduled')).toEqual([])
  })

  it('refuses a cancelled or completed interview (409)', async () => {
    const cancelled = await scheduled()
    await call('POST', `/api/interviews/${cancelled}/cancel`)
    expect((await call('POST', `/api/interviews/${cancelled}/reschedule`, { scheduled_at: LATER })).status).toBe(409)
    const done = await scheduled()
    await env.DB.prepare(`UPDATE interviews SET status = 'completed' WHERE id = ?`).bind(done).run()
    expect((await call('POST', `/api/interviews/${done}/reschedule`, { scheduled_at: LATER })).status).toBe(409)
    expect((await interview(done))?.scheduled_at).toBe(FUTURE)
  })

  it('answers 404 for another company\'s interview', async () => {
    const id = await scheduled()
    const other = await seedCompanyAndRecruiter(env.DB)
    const theirs = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await call('POST', `/api/interviews/${id}/reschedule`, { scheduled_at: LATER }, theirs)).status).toBe(404)
    expect((await interview(id))?.scheduled_at).toBe(FUTURE)
  })
})

describe('cancel and reschedule — no session', () => {
  it('answers 401 with no token and with a forged one, and changes nothing', async () => {
    const id = await scheduled()
    for (const [path, body] of [[`/api/interviews/${id}/cancel`, undefined], [`/api/interviews/${id}/reschedule`, { scheduled_at: LATER }]] as const) {
      const ctx = createExecutionContext()
      const bare = await worker.fetch(new Request(`https://test.local${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
      }), env as unknown as Env, ctx)
      await waitOnExecutionContext(ctx)
      expect(bare.status, `${path} with no token`).toBe(401)
      expect((await call('POST', path, body, 'not.a.token')).status, `${path} with a forged token`).toBe(401)
    }
    expect(await interview(id)).toMatchObject({ status: 'scheduled', scheduled_at: FUTURE })
    expect(await recipients(id, 'interview_cancelled')).toEqual([])
    expect(await recipients(id, 'interview_rescheduled')).toEqual([])
  })
})

describe('POST /api/interviews/:id/feedback — a cancelled interview', () => {
  it('refuses feedback (409) and writes none', async () => {
    const id = await scheduled()
    await call('POST', `/api/interviews/${id}/cancel`)
    const res = await call('POST', `/api/interviews/${id}/feedback`, {
      technical_score: 4, communication_score: 4, problem_solving_score: 4, culture_score: 4, recommendation: 'yes',
    })
    expect(res.status).toBe(409)
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM interview_feedback WHERE interview_id = ?').bind(id).first<{ n: number }>()
    expect(n?.n).toBe(0)
    expect((await interview(id))?.status).toBe('cancelled')
  })
})

// ── The queue sends a reminder only while it is still true ──────────────────

/** A reminder that is due now, for an interview at `at`, to an address the sender does not skip. */
async function dueReminder(interviewId: string, at: string) {
  return insertQueuedEmail(env.DB, {
    recipient_email: `${interviewId}@acme.io`,
    email_type: 'interview_reminder',
    company_id: companyId,
    scheduled_for: new Date(Date.now() - 60_000).toISOString(),
    template_data: JSON.stringify({
      interviewId, recipientRole: 'candidate', recipientName: 'Dana Cho', candidateName: 'Dana Cho', companyName: 'Acme',
      jobTitle: 'Data Engineer', scheduledAt: at, timeZone: 'UTC', durationMinutes: 45, frontendUrl: 'https://app.example.com',
    }),
  })
}
const rowOf = (id: string) => env.DB.prepare('SELECT status, last_error FROM email_queue WHERE id = ?').bind(id)
  .first<{ status: string; last_error: string | null }>()

describe('processEmailQueue — interview reminders', () => {
  beforeEach(async () => { await env.DB.prepare('DELETE FROM email_queue').run() })

  it('sends the reminder of an interview still scheduled at that time', async () => {
    const id = await scheduled()
    await env.DB.prepare('DELETE FROM email_queue').run()
    const row = await dueReminder(id, FUTURE)
    await processEmailQueue(env as unknown as Env)
    expect((await rowOf(row))?.status).toBe('sent')
  })

  it.each([
    ['cancelled', `UPDATE interviews SET status = 'cancelled' WHERE id = ?`],
    ['completed (the feedback is in)', `UPDATE interviews SET status = 'completed' WHERE id = ?`],
    ['moved to another time', `UPDATE interviews SET scheduled_at = '${LATER}' WHERE id = ?`],
    ['deleted', 'DELETE FROM interviews WHERE id = ?'],
  ])('does not send the reminder of an interview that was %s', async (_name, sql) => {
    const id = await scheduled()
    await env.DB.prepare('DELETE FROM email_queue').run()
    const row = await dueReminder(id, FUTURE)
    await env.DB.prepare(sql).bind(id).run()
    fetchSpy.mockClear()
    await processEmailQueue(env as unknown as Env)
    expect(await rowOf(row)).toEqual({ status: 'skipped', last_error: 'The interview was cancelled, moved or has taken place — not sent' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('GET /api/analytics/summary — a cancelled interview is not counted', () => {
  it('counts only the interviews that stand', async () => {
    await scheduled()
    const gone = await scheduled()
    await call('POST', `/api/interviews/${gone}/cancel`)
    const res = await call('GET', '/api/analytics/summary')
    expect(((await res.json()) as { data: { total_interviews: number } }).data.total_interviews).toBe(1)
  })
})

// ── Audit findings (SYN-110) ─────────────────────────────────────────────────

const pending = (id: string) => env.DB.prepare(
  `SELECT email_type, json_extract(template_data, '$.scheduledAt') AS at FROM email_queue
    WHERE status = 'pending' AND json_extract(template_data, '$.interviewId') = ? ORDER BY email_type, at`,
).bind(id).all<{ email_type: string; at: string }>().then((r) => r.results)

describe('cancel and reschedule — the unsent emails of the old plan', () => {
  it('a move and a move back leave the two reminders of the time that stands, not four', async () => {
    // Before: the reminders of the first time were still pending and true again after the move back.
    const id = await scheduled()
    await call('POST', `/api/interviews/${id}/reschedule`, { scheduled_at: LATER })
    await call('POST', `/api/interviews/${id}/reschedule`, { scheduled_at: FUTURE })
    expect(await pending(id)).toEqual([
      { email_type: 'interview_reminder', at: FUTURE },
      { email_type: 'interview_reminder', at: FUTURE },
    ])
  })

  it('a cancel skips an "Interview moved" email still waiting from an earlier move', async () => {
    // The provider failed or was at its limit when the interview was moved: the email waits for a retry.
    const id = await scheduled()
    const waiting = await insertQueuedEmail(env.DB, {
      recipient_email: `${id}@acme.io`, email_type: 'interview_rescheduled', company_id: companyId,
      scheduled_for: new Date(Date.now() + 60 * 60_000).toISOString(),
      template_data: JSON.stringify({ interviewId: id, scheduledAt: FUTURE, previousScheduledAt: LATER }),
    })
    await call('POST', `/api/interviews/${id}/cancel`)
    expect((await rowOf(waiting))?.status).toBe('skipped')
  })

  it('a cancel leaves no email of the interview pending', async () => {
    const id = await scheduled()
    expect(await pending(id)).toHaveLength(2)
    await call('POST', `/api/interviews/${id}/cancel`)
    expect(await pending(id)).toEqual([])
  })
})

describe('cancel and reschedule — an interviewer id of another company', () => {
  // Rows from before SYN-071 can hold another company's user id: that user must not be told.
  it('emails nobody outside the company on a cancel or a move', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const outsider = `${other.recruiterId}@test.local`
    const moved = await scheduled()
    const cancelled = await scheduled()
    for (const id of [moved, cancelled]) {
      await env.DB.prepare('UPDATE interviews SET interviewer_id = ?, interviewer_email = ? WHERE id = ?').bind(other.recruiterId, outsider, id).run()
    }
    await call('POST', `/api/interviews/${moved}/reschedule`, { scheduled_at: LATER })
    await call('POST', `/api/interviews/${cancelled}/cancel`)
    const toOutsider = await env.DB.prepare('SELECT email_type FROM email_queue WHERE recipient_email = ?').bind(outsider).all()
    expect(toOutsider.results).toEqual([])
    expect(await recipients(cancelled, 'interview_cancelled')).toEqual([INVITED(candidateId)])
  })
})

describe('processEmailQueue — an invitation of an interview changed since', () => {
  beforeEach(async () => { await env.DB.prepare('DELETE FROM email_queue').run() })

  it.each(['interview_scheduled', 'magic_link', 'interview_rescheduled'])('does not send a pending %s of a cancelled interview', async (type) => {
    const id = await scheduled()
    await env.DB.prepare('DELETE FROM email_queue').run()
    const row = await insertQueuedEmail(env.DB, {
      recipient_email: `${id}@acme.io`, email_type: type, company_id: companyId,
      scheduled_for: new Date(Date.now() - 60_000).toISOString(),
      template_data: JSON.stringify({
        interviewId: id, interviewerName: 'Sam', candidateName: 'Dana Cho', companyName: 'Acme', jobTitle: 'Data Engineer',
        scheduledAt: FUTURE, timeZone: 'UTC', durationMinutes: 45, frontendUrl: 'https://app.example.com',
      }),
    })
    await env.DB.prepare(`UPDATE interviews SET status = 'cancelled' WHERE id = ?`).bind(id).run()
    fetchSpy.mockClear()
    await processEmailQueue(env as unknown as Env)
    expect((await rowOf(row))?.status).toBe('skipped')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('createFeedback — an interview cancelled meanwhile', () => {
  // The route checks the status first; a cancel can land between that check and the write.
  it('refuses (409), writes no feedback and leaves the interview cancelled', async () => {
    const id = await scheduled()
    await env.DB.prepare(`UPDATE interviews SET status = 'cancelled' WHERE id = ?`).bind(id).run()
    await expect(createFeedback(env.DB, {
      interview_id: id, interviewer_id: interviewerId, technical_score: 4, communication_score: 4,
      problem_solving_score: 4, culture_score: 4, recommendation: 'yes',
    })).rejects.toMatchObject({ statusCode: 409 })
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM interview_feedback WHERE interview_id = ?').bind(id).first<{ n: number }>()
    expect(n?.n).toBe(0)
    expect((await interview(id))?.status).toBe('cancelled')
  })
})

describe('PATCH /api/interviews/:id — a cancelled interview', () => {
  // The candidate and the interviewer were told it is cancelled: PATCH must not undo that in silence.
  it.each(['scheduled', 'completed'])('refuses to set its status to %s (409), and it stays cancelled', async (status) => {
    const id = await scheduled()
    await call('POST', `/api/interviews/${id}/cancel`)
    expect((await call('PATCH', `/api/interviews/${id}`, { status })).status).toBe(409)
    expect((await interview(id))?.status).toBe('cancelled')
  })

  it('still saves its notes', async () => {
    const id = await scheduled()
    await call('POST', `/api/interviews/${id}/cancel`)
    expect((await call('PATCH', `/api/interviews/${id}`, { meeting_notes: 'Moved to next month' })).status).toBe(200)
  })
})
