import { Hono, type Context } from 'hono'
import { zv } from '../types/api'
import { z } from 'zod'
import type { Env } from '../types/bindings'
import { recruiterOnly, requireOwnInterview } from '../middleware/authorize'
import {
  createInterviewSchema,
  updateInterviewSchema,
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
  createFeedback,
  getFeedback,
} from '../db/queries/interviews'
import { advanceCandidateStage, getCandidate, requireProcessed } from '../db/queries/candidates'
import { auditCandidate } from '../db/queries/audit'
import { getJob } from '../db/queries/jobs'
import { findUserById, findUserByEmailInCompany } from '../db/queries/users'
import { queueEmail } from '../db/queries/email'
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

router.use('*', authMiddleware)

// GET /api/interviews — list interviews for the company
router.get('/', zv('query', listInterviewsQuerySchema), async (c) => {
  const { status, from, to, page, limit } = c.req.valid('query')
  const user = c.get('user')

  const interviewerId = user.role === 'interviewer' ? user.sub : undefined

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
router.post('/', recruiterOnly, zv('json', createInterviewSchema), async (c) => {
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
  let interviewer: Awaited<ReturnType<typeof findUserById>> = null
  if (interviewerId) {
    interviewer = await findUserById(db, interviewerId)
    if (!interviewer || interviewer.company_id !== user.company_id) {
      throw new z.ZodError([{ code: 'custom', path: ['interviewer_id'], message: 'This interviewer is not on your team.' }])
    }
  } else if (body.interviewer_email) {
    interviewer = await findUserByEmailInCompany(db, body.interviewer_email, user.company_id)
    if (interviewer) {
      interviewerId = interviewer.id
    } else if ((await inviteConflict(db, user.company_id, body.interviewer_email.trim().toLowerCase())) === 'other_company') {
      // Not on the team and cannot be invited to it: refuse before anything is written.
      throw new z.ZodError([{
        code: 'custom', path: ['interviewer_email'],
        message: `${body.interviewer_email} has a Synthire account with another company and cannot interview for yours.`,
      }])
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

  // The interviewer gets the recruiter's notes, which the candidate must never
  // see (SYN-071) — so the interviewer cannot be the candidate. The candidate's
  // address in "Interviewer email" used to invite the candidate onto the team.
  const interviewerAddress = (interviewer?.email ?? resolvedInterviewerEmail)?.trim().toLowerCase()
  if (interviewerAddress && [candidate.email, body.candidate_email_override].some((a) => a?.trim().toLowerCase() === interviewerAddress)) {
    throw new z.ZodError([{
      code: 'custom', path: [body.interviewer_id ? 'interviewer_id' : 'interviewer_email'],
      message: 'The interviewer cannot be the candidate. Name someone else to run the interview.',
    }])
  }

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
  // person could not get (SYN-003).
  if (!interviewerId && resolvedInterviewerEmail) {
    await ensureInvited(db, {
      companyId: user.company_id,
      companyName,
      email: resolvedInterviewerEmail,
      invitedBy: { id: user.sub, name: user.name },
      frontendUrl: c.env.FRONTEND_ORIGIN,
      interview: {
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
    candidate_id: body.candidate_id,
    job_id: body.job_id,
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

  await followInPipeline(c, body.candidate_id, user.company_id, 'scheduled', 'interview_scheduled')

  // Fire-and-forget email queuing — wrapped in waitUntil so the Worker isn't killed after response
  c.executionCtx.waitUntil((async () => {
    try {
      const candidateEmail = body.candidate_email_override || candidate.email
      const candidateName = candidate.name
      const jobTitle = job?.title ?? 'Unknown Position'
      const scheduledAt = body.scheduled_at
      const timeZone = body.timezone ?? null
      const durationMinutes = body.duration_minutes ?? 60
      const videoLink = body.video_link
      const frontendUrl = c.env.FRONTEND_ORIGIN

      if (interviewer) {
        // 1b. Magic link to registered interviewer
        await queueEmail(db, {
          companyId: user.company_id,
          recipientEmail: interviewer.email,
          emailType: 'magic_link',
          templateData: {
            interviewId: interview.id,
            interviewerName: interviewer.name,
            candidateName,
            jobTitle,
            scheduledAt,
            timeZone,
            durationMinutes,
            videoLink: videoLink ?? undefined,
            overallScore: candidate.overall_score ?? undefined,
            recruiterNotes,
            frontendUrl,
          },
        })
      }

      // 2. Interview scheduled notification to candidate
      if (candidateEmail) {
        await queueEmail(db, {
          companyId: user.company_id,
          recipientEmail: candidateEmail,
          emailType: 'interview_scheduled',
          templateData: {
            candidateName,
            companyName,
            jobTitle,
            scheduledAt,
            timeZone,
            durationMinutes,
            videoLink: videoLink ?? undefined,
            interviewId: interview.id,
            frontendUrl,
            candidateMessage: body.candidate_message,
          },
        })
      }

      // 3. 24h-before reminders — only while that moment is still ahead. For an
      // interview under 24 h away the queue would send it at once, right after
      // the invitation that already gives the time (SYN-066).
      const reminderTime = new Date(new Date(scheduledAt).getTime() - 24 * 60 * 60 * 1000)
      const remind = reminderTime.getTime() > Date.now()

      if (remind && interviewer) {
        await queueEmail(db, {
          companyId: user.company_id,
          recipientEmail: interviewer.email,
          emailType: 'interview_reminder',
          templateData: {
            interviewId: interview.id,
            recipientRole: 'interviewer',
            recipientName: interviewer.name,
            candidateName,
            companyName,
            jobTitle,
            scheduledAt,
            timeZone,
            durationMinutes,
            videoLink: videoLink ?? undefined,
            frontendUrl,
          },
          scheduledFor: reminderTime,
        })
      }

      if (remind && candidateEmail) {
        await queueEmail(db, {
          companyId: user.company_id,
          recipientEmail: candidateEmail,
          emailType: 'interview_reminder',
          templateData: {
            interviewId: interview.id,
            recipientRole: 'candidate',
            recipientName: candidateName,
            candidateName,
            companyName,
            jobTitle,
            scheduledAt,
            timeZone,
            durationMinutes,
            videoLink: videoLink ?? undefined,
            frontendUrl,
          },
          scheduledFor: reminderTime,
        })
      }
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

  requireOwnInterview(user, interview.interviewer_id)

  return c.json(apiResponse(interview))
})

// PATCH /api/interviews/:id — update status or meeting notes
router.patch(
  '/:id',
  recruiterOnly,
  zv('json', updateInterviewSchema),
  async (c) => {
    const body = c.req.valid('json')
    const user = c.get('user')

    const interview = await updateInterview(c.env.DB, c.req.param('id'), user.company_id, body)
    if (!interview) {
      throw new AppError('Interview not found', 404)
    }

    return c.json(apiResponse(interview))
  }
)

// GET /api/interviews/:id/feedback — get submitted feedback for an interview
router.get('/:id/feedback', async (c) => {
  const user = c.get('user')
  const interviewId = c.req.param('id')
  const interview = await getInterview(c.env.DB, interviewId, user.company_id)
  if (!interview) throw new AppError('Interview not found', 404)
  requireOwnInterview(user, interview.interviewer_id)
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
  requireOwnInterview(user, interview.interviewer_id)

  const feedback = await createFeedback(db, {
    interview_id: interviewId,
    interviewer_id: user.sub,
    ...body,
  })

  await followInPipeline(c, interview.candidate_id, user.company_id, 'feedback', 'feedback_submitted')

  return c.json(apiResponse(feedback), 201)
})

export default router
