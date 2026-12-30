import { Hono, type Context } from 'hono'
import { nanoid } from 'nanoid'
import { zv } from '../types/api'
import { z } from 'zod'
import type { Env } from '../types/bindings'
import { can, hasCompanyScope, permit, requireOwnInterview } from '../middleware/authorize'
import {
  createInterviewSchema,
  updateInterviewSchema,
  rescheduleInterviewSchema,
  submitFeedbackSchema,
  apiResponse,
  paginatedResponse,
  AppError,
} from '../types/api'
import {
  createInterview,
  listInterviews,
  getInterview,
  updateInterview,
  cancelInterview,
  rescheduleInterview,
  assignInterviewer,
  createFeedback,
  getFeedback,
  type InterviewWithCandidateName,
} from '../db/queries/interviews'
import { advanceCandidateStage, getCandidate, requireProcessed } from '../db/queries/candidates'
import { auditCandidate, auditEvent, type When } from '../db/queries/audit'
import type { InterviewRow, UserRow } from '../types/db'
import { getJob } from '../db/queries/jobs'
import { findUserById, findUserByEmailInCompany } from '../db/queries/users'
import { findMember } from '../db/queries/team'
import { dropInterviewFromInviteEmail, queueEmail, skipInterviewEmailsTo, skipUnsentInterviewEmails } from '../db/queries/email'
import { processEmailQueue } from '../services/email/queue'
import { authMiddleware } from '../middleware/auth'
import { ensureInvited, inviteConflict } from '../services/team/invite'
import { reportError } from '../services/observability/report'

const listInterviewsQuerySchema = z.object({
  status: z.string().optional(),
  // A time range, as two instants: `from` inclusive, `to` exclusive. "Today" is
  // the caller's to define — the server does not know the viewer's zone (SYN-010).
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
}).refine((q) => !q.from || !q.to || Date.parse(q.to) > Date.parse(q.from), {
  message: '`to` must be after `from`',
  path: ['to'],
})

const router = new Hono<{ Bindings: Env }>()

/**
 * The pipeline follows the interview (SYN-034): forward only, never back. The
 * interview or the feedback is already saved when this runs, so a failure here
 * is reported, not returned — a 500 would invite a second interview with its
 * emails, or a second try at feedback that is already saved. The report names
 * the candidate, so the stage that was left behind can be found and set.
 * The same batch writes the audit rows (SYN-056): the event, and the move if any.
 */
async function followInPipeline(
  c: Context<{ Bindings: Env }>,
  candidateId: string,
  companyId: string,
  to: 'scheduled' | 'feedback',
  event: 'interview_scheduled' | 'feedback_submitted',
): Promise<void> {
  const db = c.env.DB
  const ids = { companyId, actorId: c.get('user').sub, candidateId }
  try {
    // The event's audit row (SYN-056), then the move with its own row.
    await db.batch([auditCandidate(db, event, ids), ...advanceCandidateStage(db, candidateId, companyId, to, ids.actorId)])
  } catch (err) {
    reportError(c.env, c.executionCtx, err, { where: 'fetch', method: 'POST', path: c.req.path, companyId, extra: { doing: `recording "${event}" and moving the candidate to "${to}"`, candidateId } })
  }
}

/**
 * The two 24-hour reminders, while that moment is still ahead. For an
 * interview under 24 h away the queue would send them at once, right after the
 * email that already gives the time (SYN-066). The queue checks each one again
 * when it is due, so a reminder of an interview cancelled or moved since is
 * not sent (SYN-110).
 */
async function queueReminders(
  db: D1Database,
  companyId: string,
  facts: InterviewFacts,
  to: { interviewer?: { email: string; name: string } | null; candidateEmail?: string | null },
): Promise<void> {
  const reminderTime = new Date(new Date(facts.scheduledAt).getTime() - 24 * 60 * 60 * 1000)
  if (reminderTime.getTime() <= Date.now()) return
  const people: [string, 'interviewer' | 'candidate', string][] = []
  if (to.interviewer) people.push([to.interviewer.email, 'interviewer', to.interviewer.name])
  if (to.candidateEmail) people.push([to.candidateEmail, 'candidate', facts.candidateName])
  for (const [recipientEmail, recipientRole, recipientName] of people) {
    await queueEmail(db, {
      companyId,
      recipientEmail,
      emailType: 'interview_reminder',
      templateData: { ...facts, recipientRole, recipientName },
      scheduledFor: reminderTime,
    })
  }
}

/** What the emails of an interview say about it. */
type InterviewFacts = {
  interviewId: string; candidateName: string; companyName: string; jobTitle: string
  scheduledAt: string; timeZone: string | null; durationMinutes: number; videoLink?: string; frontendUrl: string
}

/**
 * The interviewer's link and, while it is still ahead, their 24-hour reminder. Used by a new interview and by a
 * new interviewer. `recruiterNotes` go to the interviewer only, never into a candidate's email (SYN-071).
 */
async function queueInterviewerEmails(
  db: D1Database,
  companyId: string,
  facts: InterviewFacts,
  interviewer: { email: string; name: string },
  extra: { recruiterNotes?: string; overallScore?: number },
): Promise<void> {
  await queueEmail(db, {
    companyId,
    recipientEmail: interviewer.email,
    emailType: 'magic_link',
    templateData: { ...facts, interviewerName: interviewer.name, ...extra },
  })
  await queueReminders(db, companyId, facts, { interviewer })
}

const fieldError = (field: string, message: string) => new z.ZodError([{ code: 'custom', path: [field], message }])
const REMOVED_MEMBER = 'This person was removed from your team.'

/** The member named to run an interview: an active user of the caller's company, else 422 on `interviewer_id`. */
async function activeMember(db: D1Database, id: string, companyId: string): Promise<UserRow> {
  const member = await findMember(db, id, companyId)
  if (!member) throw fieldError('interviewer_id', 'This interviewer is not on your team.')
  if (member.status !== 'active') throw fieldError('interviewer_id', REMOVED_MEMBER)
  return member
}

/**
 * The interviewer gets the recruiter's notes, which the candidate must never see (SYN-071), so the interviewer
 * cannot be the candidate: 422 on `field` when their address is one of the candidate's, whatever its case.
 */
function refuseCandidateAsInterviewer(interviewer: string | null | undefined, candidate: (string | null | undefined)[], field: string): void {
  const address = interviewer?.trim().toLowerCase()
  if (address && candidate.some((a) => a?.trim().toLowerCase() === address)) {
    throw fieldError(field, 'The interviewer cannot be the candidate. Name someone else to run the interview.')
  }
}

router.use('*', authMiddleware)

// GET /api/interviews — list interviews for the company
// Any scope of interviews.read reads the list (checked before the validator, like permit);
// the company scope gets the company's, any other only the caller's own interviews.
router.get('/', async (c, next) => {
  if (!can(c.get('user'), 'interviews.read')) throw new AppError('Forbidden: insufficient permissions', 403)
  await next()
}, zv('query', listInterviewsQuerySchema), async (c) => {
  const { status, from, to, page, limit } = c.req.valid('query')
  const user = c.get('user')

  const interviewerId = hasCompanyScope(user, 'interviews.read') ? undefined : user.sub

  const { items, total } = await listInterviews(c.env.DB, user.company_id, {
    interviewerId,
    status,
    from,
    to,
    page,
    limit,
  })

  return c.json(paginatedResponse(items, total, page, limit))
})

// POST /api/interviews — create a new interview
router.post('/', permit('interviews.schedule'), zv('json', createInterviewSchema), async (c) => {
  const body = c.req.valid('json')
  const user = c.get('user')
  const db = c.env.DB

  const companyRow = await c.env.DB.prepare('SELECT name FROM companies WHERE id = ?')
    .bind(user.company_id)
    .first<{ name: string }>()
  const companyName = companyRow?.name ?? 'Synthire'

  // Who runs the interview: a team member (by id, or by an address that is one),
  // or an address to invite. Settled here, before anything is written — this
  // person is emailed the candidate's name and the recruiter's notes.
  let interviewerId = body.interviewer_id
  const resolvedInterviewerEmail = body.interviewer_email
  let interviewer: UserRow | null = null
  if (interviewerId) {
    interviewer = await activeMember(db, interviewerId, user.company_id)
  } else if (body.interviewer_email) {
    interviewer = await findUserByEmailInCompany(db, body.interviewer_email, user.company_id)
    if (interviewer && interviewer.status !== 'active') throw fieldError('interviewer_email', REMOVED_MEMBER)
    if (interviewer) {
      interviewerId = interviewer.id
    } else if ((await inviteConflict(db, user.company_id, body.interviewer_email.trim().toLowerCase())) === 'other_company') {
      // Not on the team and cannot be invited to it: refuse before anything is written.
      throw fieldError('interviewer_email', `${body.interviewer_email} has a Synthire account with another company and cannot interview for yours.`)
    }
    // Otherwise the address is kept on the interview and its owner is invited to
    // the team; the interview becomes theirs when they accept (SYN-003).
  }

  // Verify job exists and belongs to company
  const job = await getJob(db, body.job_id, user.company_id)
  if (!job) {
    throw new AppError('Job not found', 404)
  }

  // Verify candidate exists and belongs to company
  const candidate = await getCandidate(db, body.candidate_id, user.company_id)
  if (!candidate) {
    throw new AppError('Candidate not found', 404)
  }
  requireProcessed(candidate)

  // A candidate is a candidate for one job, and the interview moves their stage
  // in that job's pipeline (SYN-034): an interview for another job is refused.
  if (candidate.job_id !== body.job_id) {
    throw new z.ZodError([{ code: 'custom', path: ['job_id'], message: 'This candidate is not a candidate for this job.' }])
  }

  // The candidate's address in "Interviewer email" used to invite the candidate onto the team.
  refuseCandidateAsInterviewer(interviewer?.email ?? resolvedInterviewerEmail, [candidate.email, body.candidate_email_override],
    body.interviewer_id ? 'interviewer_id' : 'interviewer_email')

  // The round must be this company's. Checked here, ahead of the invitation
  // below: nothing may refuse the interview once someone has been invited to it.
  if (body.interview_type_id) {
    const round = await db
      .prepare('SELECT id FROM interview_types WHERE id = ? AND company_id = ?')
      .bind(body.interview_type_id, user.company_id)
      .first()
    if (!round) {
      throw new z.ZodError([{ code: 'custom', path: ['interview_type_id'], message: 'This interview round does not exist.' }])
    }
  }

  // What the recruiter wrote for whoever runs the interview (SYN-071). It goes
  // to that person only — never into a candidate's email.
  const recruiterNotes = body.meeting_notes?.trim() || undefined

  // Not on the team yet: invite them, before anything is written — if that is
  // refused (25 invitations pending) the recruiter must hear it, not get a 201
  // for an interview nobody was told about. The invitation carries the
  // interview's facts; the old email here linked to a page behind a login the
  // person could not get (SYN-003). The interview's id is made now, so the invitation can name it.
  const interviewId = nanoid()
  if (!interviewerId && resolvedInterviewerEmail) {
    await ensureInvited(db, {
      companyId: user.company_id,
      companyName,
      email: resolvedInterviewerEmail,
      role: 'interviewer',
      invitedBy: { id: user.sub, name: user.name },
      frontendUrl: c.env.FRONTEND_ORIGIN,
      interview: {
        interviewId,
        candidateName: candidate.name,
        jobTitle: job.title,
        scheduledAt: body.scheduled_at,
        timeZone: body.timezone ?? null,
        durationMinutes: body.duration_minutes ?? 60,
        notes: recruiterNotes,
      },
    })
  }

  const interview = await createInterview(db, {
    id: interviewId,
    candidate_id: body.candidate_id,
    job_id: body.job_id,
    candidate_email: body.candidate_email_override || candidate.email || undefined,
    interviewer_id: interviewerId ?? null,
    interviewer_email: interviewerId ? undefined : resolvedInterviewerEmail,
    interview_type_id: body.interview_type_id,
    scheduled_at: body.scheduled_at,
    duration_minutes: body.duration_minutes,
    video_link: body.video_link,
    meeting_notes: recruiterNotes,
    timezone: body.timezone,
    company_id: user.company_id,
  })
  // Removed after the read above: the insert wrote nothing, so neither does anything after it.
  if (!interview) throw fieldError(body.interviewer_id ? 'interviewer_id' : 'interviewer_email', REMOVED_MEMBER)

  await followInPipeline(c, body.candidate_id, user.company_id, 'scheduled', 'interview_scheduled')

  // Fire-and-forget email queuing — wrapped in waitUntil so the Worker isn't killed after response
  c.executionCtx.waitUntil((async () => {
    try {
      const candidateEmail = body.candidate_email_override || candidate.email
      const facts: InterviewFacts = {
        interviewId: interview.id,
        candidateName: candidate.name,
        companyName,
        jobTitle: job?.title ?? 'Unknown Position',
        scheduledAt: body.scheduled_at,
        timeZone: body.timezone ?? null,
        durationMinutes: body.duration_minutes ?? 60,
        videoLink: body.video_link ?? undefined,
        frontendUrl: c.env.FRONTEND_ORIGIN,
      }

      // 1. The team member's link and reminder.
      if (interviewer) {
        await queueInterviewerEmails(db, user.company_id, facts, interviewer, { recruiterNotes, overallScore: candidate.overall_score ?? undefined })
      }

      // 2. Interview scheduled notification to candidate
      if (candidateEmail) {
        await queueEmail(db, {
          companyId: user.company_id,
          recipientEmail: candidateEmail,
          emailType: 'interview_scheduled',
          templateData: { ...facts, candidateMessage: body.candidate_message },
        })
      }

      // 3. The candidate's 24h-before reminder.
      await queueReminders(db, user.company_id, facts, { candidateEmail })

      // Process the queue immediately so emails send right away
      // (cron runs every minute but this ensures instant delivery)
      await processEmailQueue(c.env, c.executionCtx)
    } catch (err) {
      // After the response: the interview exists, its emails may not.
      reportError(c.env, c.executionCtx, err, { where: 'fetch', method: 'POST', path: '/api/interviews', extra: { doing: 'queueing the emails of a new interview' } })
    }
  })())

  return c.json(apiResponse(interview), 201)
})

// GET /api/interviews/:id — get a single interview
router.get('/:id', async (c) => {
  const user = c.get('user')
  const interview = await getInterview(c.env.DB, c.req.param('id'), user.company_id)

  if (!interview) {
    throw new AppError('Interview not found', 404)
  }

  requireOwnInterview(user, 'interviews.read', interview.interviewer_id)

  return c.json(apiResponse(interview))
})

// PATCH /api/interviews/:id — update status or meeting notes, or name a new interviewer (alone)
router.patch(
  '/:id',
  permit('interviews.schedule'),
  zv('json', updateInterviewSchema),
  async (c) => {
    const body = c.req.valid('json')
    const user = c.get('user')
    if (body.interviewer_id !== undefined) return c.json(apiResponse(await newInterviewer(c, body.interviewer_id)))

    const interview = await updateInterview(c.env.DB, c.req.param('id'), user.company_id, body)
    if (!interview) {
      throw new AppError('Interview not found', 404)
    }

    return c.json(apiResponse(interview))
  }
)

/**
 * SYN-110 — cancel or move a scheduled interview. Both are recruiter-only, act
 * only on a `scheduled` interview (409 otherwise), and tell the candidate (at
 * the address the invitation went to) and the interviewer (the team member, or
 * the address still invited). The candidate's stage is left as it is.
 */
async function scheduledInterview(c: Context<{ Bindings: Env }>) {
  const interview = await getInterview(c.env.DB, c.req.param('id') ?? '', c.get('user').company_id)
  if (!interview) throw new AppError('Interview not found', 404)
  if (interview.status !== 'scheduled') throw new AppError(`This interview is ${interview.status === 'cancelled' ? 'cancelled' : 'over'} and cannot be changed.`, 409)
  return interview
}
const STATE_CHANGED = 'This interview was changed by someone else. Reload it and try again.'

/** What the emails of a changed interview say: its time from `after`, the rest from the row read before the change. */
async function interviewFacts(
  c: Context<{ Bindings: Env }>,
  before: InterviewWithCandidateName,
  after: { scheduled_at: string; timezone: string | null; duration_minutes: number },
  candidate: { name: string } | null,
): Promise<InterviewFacts> {
  const company = await c.env.DB.prepare('SELECT name FROM companies WHERE id = ?').bind(c.get('user').company_id).first<{ name: string }>()
  return {
    interviewId: before.id,
    candidateName: candidate?.name ?? before.candidate_name ?? 'the candidate',
    companyName: company?.name ?? 'Synthire',
    jobTitle: before.job_title ?? 'the role',
    scheduledAt: after.scheduled_at,
    timeZone: after.timezone,
    durationMinutes: after.duration_minutes,
    videoLink: before.video_link ?? undefined,
    frontendUrl: c.env.FRONTEND_ORIGIN,
  }
}

/** Queues the change's emails after the response, then sends what is due. */
function tellOfChange(
  c: Context<{ Bindings: Env }>,
  before: InterviewWithCandidateName,
  after: { scheduled_at: string; timezone: string | null; duration_minutes: number },
  change: { type: 'interview_cancelled' } | { type: 'interview_rescheduled'; previousScheduledAt: string },
): void {
  const db = c.env.DB
  const companyId = c.get('user').company_id
  c.executionCtx.waitUntil((async () => {
    try {
      // First, so nothing of the old plan goes out: the invitation, the link, the reminders, an earlier "Interview moved".
      await skipUnsentInterviewEmails(db, before.id)
      const candidate = await getCandidate(db, before.candidate_id, companyId)
      // A row from before SYN-071 can name another company's user: that user is told nothing.
      const member = before.interviewer_id ? await findUserById(db, before.interviewer_id) : null
      const interviewer = member?.company_id === companyId ? member : null
      const facts = await interviewFacts(c, before, after, candidate)
      const candidateEmail = before.candidate_email ?? candidate?.email ?? null
      const people: [string, 'candidate' | 'interviewer', string][] = []
      if (candidateEmail) people.push([candidateEmail, 'candidate', facts.candidateName])
      const interviewerEmail = before.interviewer_id ? interviewer?.email : before.interviewer_email
      if (interviewerEmail) people.push([interviewerEmail, 'interviewer', interviewer?.name ?? 'there'])
      for (const [recipientEmail, recipientRole, recipientName] of people) {
        await queueEmail(db, {
          companyId, recipientEmail, emailType: change.type,
          templateData: { ...facts, ...('previousScheduledAt' in change ? { previousScheduledAt: change.previousScheduledAt } : {}), recipientRole, recipientName },
        })
      }
      if (change.type === 'interview_rescheduled') {
        await queueReminders(db, companyId, facts, { interviewer: interviewer ? { email: interviewer.email, name: interviewer.name } : null, candidateEmail })
      }
      await processEmailQueue(c.env, c.executionCtx)
    } catch (err) {
      // After the response: the change is saved, its emails may not be.
      reportError(c.env, c.executionCtx, err, { where: 'fetch', method: 'POST', path: c.req.path, companyId, extra: { doing: `queueing the "${change.type}" emails`, interviewId: before.id } })
    }
  })())
}

/** The caller's row about a change of a scheduled interview, on the change's own condition (SYN-172). */
const interviewRow = (
  c: Context<{ Bindings: Env }>, i: InterviewRow, action: 'interview_cancelled' | 'interview_moved' | 'interviewer_assigned', when: When,
  detail?: Record<string, string | null>,
) =>
  auditEvent(c.env.DB, {
    companyId: c.get('user').company_id, actorId: c.get('user').sub, action,
    target: { type: 'interview', id: i.id }, candidateId: i.candidate_id, jobId: i.job_id, detail,
  }, when)

/**
 * SYN-166 — a new interviewer for a scheduled interview, in the shape of a cancel or a move: the row read, one batch
 * (the `interviewer_assigned` row, then the UPDATE on the state read), the emails after the response. Any role may
 * run an interview (C14); the member's address must not be the candidate's (SYN-071). The same member again changes nothing.
 */
async function newInterviewer(c: Context<{ Bindings: Env }>, to: string) {
  const db = c.env.DB
  const companyId = c.get('user').company_id
  const before = await scheduledInterview(c)
  const member = await activeMember(db, to, companyId)
  const candidate = await getCandidate(db, before.candidate_id, companyId)
  refuseCandidateAsInterviewer(member.email, [candidate?.email, before.candidate_email], 'interviewer_id')
  if (before.interviewer_id === member.id) return before

  // Who ran it before: the member's id, the invited address, or nobody — never a name.
  const from = before.interviewer_id ?? before.interviewer_email
  const after = await assignInterviewer(db, before.id, companyId, member.id, before, (when) => interviewRow(c, before, 'interviewer_assigned', when, { from }))
  if (!after) throw new AppError(STATE_CHANGED, 409)

  c.executionCtx.waitUntil((async () => {
    try {
      // The one before, found as tellOfChange finds them: a member of the company, or the address still invited.
      const invited = before.interviewer_id ? null : before.interviewer_email
      const was = before.interviewer_id ? (await findMember(db, before.interviewer_id, companyId))?.email : invited
      if (was) await skipInterviewEmailsTo(db, before.id, was)
      if (invited) await dropInterviewFromInviteEmail(db, companyId, invited, before.id)
      const facts = await interviewFacts(c, before, after, candidate)
      await queueInterviewerEmails(db, companyId, facts, member, {
        recruiterNotes: after.meeting_notes?.trim() || undefined, overallScore: candidate?.overall_score ?? undefined,
      })
      await processEmailQueue(c.env, c.executionCtx)
    } catch (err) {
      // After the response: the new interviewer is saved, their emails may not be.
      reportError(c.env, c.executionCtx, err, { where: 'fetch', method: 'PATCH', path: c.req.path, companyId, extra: { doing: 'queueing the emails of a new interviewer', interviewId: before.id } })
    }
  })())
  return { ...after, candidate_name: before.candidate_name, job_title: before.job_title, interviewer_name: member.name }
}

// POST /api/interviews/:id/cancel
router.post('/:id/cancel', permit('interviews.schedule'), async (c) => {
  const before = await scheduledInterview(c)
  const cancelled = await cancelInterview(c.env.DB, before.id, c.get('user').company_id, (when) => interviewRow(c, before, 'interview_cancelled', when))
  if (!cancelled) throw new AppError(STATE_CHANGED, 409)
  tellOfChange(c, before, cancelled, { type: 'interview_cancelled' })
  return c.json(apiResponse(cancelled))
})

// POST /api/interviews/:id/reschedule
router.post('/:id/reschedule', permit('interviews.schedule'), zv('json', rescheduleInterviewSchema), async (c) => {
  const body = c.req.valid('json')
  const before = await scheduledInterview(c)
  const moved = await rescheduleInterview(c.env.DB, before.id, c.get('user').company_id, before.scheduled_at, body,
    (when) => interviewRow(c, before, 'interview_moved', when))
  if (!moved) throw new AppError(STATE_CHANGED, 409)
  tellOfChange(c, before, moved, { type: 'interview_rescheduled', previousScheduledAt: before.scheduled_at })
  return c.json(apiResponse(moved))
})

// GET /api/interviews/:id/feedback — get submitted feedback for an interview
router.get('/:id/feedback', async (c) => {
  const user = c.get('user')
  const interviewId = c.req.param('id')
  const interview = await getInterview(c.env.DB, interviewId, user.company_id)
  if (!interview) throw new AppError('Interview not found', 404)
  requireOwnInterview(user, 'interviews.read', interview.interviewer_id)
  const feedback = await getFeedback(c.env.DB, interviewId)
  return c.json(apiResponse(feedback))
})

// POST /api/interviews/:id/feedback — submit feedback for an interview
router.post('/:id/feedback', zv('json', submitFeedbackSchema), async (c) => {
  const body = c.req.valid('json')
  const user = c.get('user')
  const db = c.env.DB
  const interviewId = c.req.param('id')

  const interview = await getInterview(db, interviewId, user.company_id)
  if (!interview) {
    throw new AppError('Interview not found', 404)
  }

  // Interviewers can only submit feedback for their own interviews
  requireOwnInterview(user, 'feedback.write', interview.interviewer_id)

  const feedback = await createFeedback(db, {
    interview_id: interviewId,
    interviewer_id: user.sub,
    ...body,
  })

  await followInPipeline(c, interview.candidate_id, user.company_id, 'feedback', 'feedback_submitted')

  return c.json(apiResponse(feedback), 201)
})

export default router
