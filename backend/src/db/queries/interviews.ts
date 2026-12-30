import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { nanoid } from 'nanoid'
import { runWithAudit, type When } from './audit'
import type { InterviewRow, InterviewTypeRow, InterviewFeedbackRow } from '../../types/db'
import { AppError } from '../../types/api'

// ── Interview Types ──────────────────────────────────────────────────────────

export async function listInterviewTypes(
  db: D1Database,
  companyId: string
): Promise<InterviewTypeRow[]> {
  const rows = await db
    .prepare('SELECT * FROM interview_types WHERE company_id = ? ORDER BY position ASC, created_at ASC, id ASC')
    .bind(companyId)
    .all<InterviewTypeRow>()
  return rows.results ?? []
}

export async function createInterviewType(
  db: D1Database,
  companyId: string,
  data: {
    name: string
    duration_minutes: number
    description?: string
    required: boolean
    position: number
  }
): Promise<InterviewTypeRow> {
  const id = nanoid()
  const now = new Date().toISOString()

  await db
    .prepare(
      `INSERT INTO interview_types (id, company_id, name, duration_minutes, description, required, position, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      companyId,
      data.name,
      data.duration_minutes,
      data.description ?? null,
      data.required ? 1 : 0,
      data.position,
      now
    )
    .run()

  const row = await db
    .prepare('SELECT * FROM interview_types WHERE id = ? LIMIT 1')
    .bind(id)
    .first<InterviewTypeRow>()

  if (!row) throw new AppError('Failed to retrieve created interview type', 500)
  return row
}

export async function updateInterviewType(
  db: D1Database,
  id: string,
  companyId: string,
  data: Partial<{
    name: string
    duration_minutes: number
    description: string
    required: boolean
    position: number
  }>
): Promise<InterviewTypeRow | null> {
  const setClauses: string[] = []
  const params: unknown[] = []

  if (data.name !== undefined) { setClauses.push('name = ?'); params.push(data.name) }
  if (data.duration_minutes !== undefined) { setClauses.push('duration_minutes = ?'); params.push(data.duration_minutes) }
  if (data.description !== undefined) { setClauses.push('description = ?'); params.push(data.description) }
  if (data.required !== undefined) { setClauses.push('required = ?'); params.push(data.required ? 1 : 0) }
  if (data.position !== undefined) { setClauses.push('position = ?'); params.push(data.position) }

  if (setClauses.length === 0) {
    return db
      .prepare('SELECT * FROM interview_types WHERE id = ? AND company_id = ? LIMIT 1')
      .bind(id, companyId)
      .first<InterviewTypeRow>()
  }

  params.push(id, companyId)

  await db
    .prepare(`UPDATE interview_types SET ${setClauses.join(', ')} WHERE id = ? AND company_id = ?`)
    .bind(...params)
    .run()

  return db
    .prepare('SELECT * FROM interview_types WHERE id = ? AND company_id = ? LIMIT 1')
    .bind(id, companyId)
    .first<InterviewTypeRow>()
}

export async function deleteInterviewType(
  db: D1Database,
  id: string,
  companyId: string
): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM interview_types WHERE id = ? AND company_id = ?')
    .bind(id, companyId)
    .run()
  return (result.meta?.changes ?? 0) > 0
}

// ── Interviews ───────────────────────────────────────────────────────────────

export async function createInterview(
  db: D1Database,
  data: {
    candidate_id: string
    job_id: string
    company_id: string
    interviewer_id: string | null
    interviewer_email?: string
    interview_type_id?: string
    scheduled_at: string
    duration_minutes: number
    video_link?: string
    meeting_notes?: string
    timezone?: string
    /** Where the candidate's invitation goes, so later changes reach the same inbox (SYN-110). */
    candidate_email?: string
    /** Given when something written before the interview must name it: the invitation of its interviewer. */
    id?: string
  }
): Promise<InterviewRow | null> {
  const id = data.id ?? nanoid()
  const now = new Date().toISOString()

  // A named interviewer must still be an active member of the company when the row is written: the statement
  // decides, so a removal that lands after the route's read cannot leave an interview with a removed member.
  // Null (nothing written) when it is not.
  const res = await db
    .prepare(
      `INSERT INTO interviews (
        id, candidate_id, job_id, company_id, interviewer_id, interviewer_email, interview_type_id,
        scheduled_at, duration_minutes, video_link, meeting_notes, timezone, candidate_email, status,
        email_sent_at, reminder_sent_at, created_at
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', NULL, NULL, ?
      WHERE ?15 IS NULL OR EXISTS (SELECT 1 FROM users u WHERE u.id = ?15 AND u.company_id = ?4 AND u.status = 'active')`
    )
    .bind(
      id,
      data.candidate_id,
      data.job_id,
      data.company_id,
      data.interviewer_id ?? null,
      data.interviewer_email ?? null,
      data.interview_type_id ?? null,
      data.scheduled_at,
      data.duration_minutes,
      data.video_link ?? null,
      data.meeting_notes ?? null,
      data.timezone ?? null,
      data.candidate_email ?? null,
      now,
      data.interviewer_id ?? null
    )
    .run()
  if (res.meta.changes === 0) return null

  const row = await db
    .prepare('SELECT * FROM interviews WHERE id = ? LIMIT 1')
    .bind(id)
    .first<InterviewRow>()

  if (!row) throw new AppError('Failed to retrieve created interview', 500)
  return row
}

export type InterviewWithCandidateName = InterviewRow & {
  candidate_name: string | null
  /** The team member the interview is assigned to. Null for someone only invited (see `interviewer_email`) and for nobody. */
  interviewer_name: string | null
  /** The title of the job the interview is for — rows of the same person on two jobs read the same without it (SYN-035). */
  job_title: string | null
}

/**
 * The names an interview is shown with. The interviewer's comes from a user of
 * the same company only: the interview page used to show the viewer's own name
 * as the interviewer because the row carried just an id (SYN-082), and an old
 * row can hold the id of another company's user (not checked before SYN-071).
 * The job's title and the candidate's name are joined the same way: from a row
 * of the same company only (SYN-035, SYN-092).
 */
const INTERVIEW_WITH_NAMES = `SELECT i.*, c.name AS candidate_name, u.name AS interviewer_name, j.title AS job_title
       FROM interviews i
       LEFT JOIN candidates c ON c.id = i.candidate_id AND c.company_id = i.company_id
       LEFT JOIN users u ON u.id = i.interviewer_id AND u.company_id = i.company_id
       LEFT JOIN jobs j ON j.id = i.job_id AND j.company_id = i.company_id`

export async function listInterviews(
  db: D1Database,
  companyId: string,
  opts: { interviewerId?: string; status?: string; from?: string; to?: string; page: number; limit: number }
): Promise<{ items: InterviewWithCandidateName[]; total: number }> {
  const { interviewerId, status, from, to, page, limit } = opts
  const offset = (page - 1) * limit

  const conditions: string[] = ['i.company_id = ?']
  const params: unknown[] = [companyId]

  if (interviewerId) {
    conditions.push('i.interviewer_id = ?')
    params.push(interviewerId)
  }

  if (status) {
    conditions.push('i.status = ?')
    params.push(status)
  } else {
    // A cancelled interview is off the calendar: every count and list leaves it
    // out unless it is asked for by name (SYN-110).
    conditions.push("i.status <> 'cancelled'")
  }

  // datetime() on both sides: stored times are ISO strings with or without
  // milliseconds, and comparing those as text orders the same instant two ways.
  if (from) {
    conditions.push('datetime(i.scheduled_at) >= datetime(?)')
    params.push(from)
  }
  if (to) {
    conditions.push('datetime(i.scheduled_at) < datetime(?)')
    params.push(to)
  }

  const where = conditions.join(' AND ')

  const countResult = await db
    .prepare(`SELECT COUNT(*) as total FROM interviews i WHERE ${where}`)
    .bind(...params)
    .first<{ total: number }>()

  const total = countResult?.total ?? 0

  // `i.id` last: interviews at the same time must keep one order, or two pages
  // of the list could repeat an interview or skip one (SYN-072).
  const rows = await db
    .prepare(
      `${INTERVIEW_WITH_NAMES}
       WHERE ${where}
       ORDER BY i.scheduled_at DESC, i.id
       LIMIT ? OFFSET ?`
    )
    .bind(...params, limit, offset)
    .all<InterviewWithCandidateName>()

  return { items: rows.results ?? [], total }
}

export async function getInterview(
  db: D1Database,
  id: string,
  companyId: string
): Promise<InterviewWithCandidateName | null> {
  return db
    .prepare(
      `${INTERVIEW_WITH_NAMES}
       WHERE i.id = ? AND i.company_id = ? LIMIT 1`
    )
    .bind(id, companyId)
    .first<InterviewWithCandidateName>()
}

/**
 * True when this interviewer has an interview (any status) for the candidate
 * or job. It is what lets an interviewer read that record; the check runs on
 * every request, so a future reassignment takes effect immediately.
 */
export async function hasAssignedInterview(
  db: D1Database,
  companyId: string,
  interviewerId: string,
  target: { candidateId: string } | { jobId: string }
): Promise<boolean> {
  const [column, value] = 'candidateId' in target
    ? ['candidate_id', target.candidateId]
    : ['job_id', target.jobId]
  const row = await db
    .prepare(`SELECT 1 AS ok FROM interviews WHERE company_id = ? AND interviewer_id = ? AND ${column} = ? LIMIT 1`)
    .bind(companyId, interviewerId, value)
    .first()
  return row !== null
}

export async function updateInterview(
  db: D1Database,
  id: string,
  companyId: string,
  data: Partial<{
    status: string
    meeting_notes: string
    email_sent_at: string
    reminder_sent_at: string
  }>
): Promise<InterviewRow | null> {
  const setClauses: string[] = []
  const params: unknown[] = []

  if (data.status !== undefined) { setClauses.push('status = ?'); params.push(data.status) }
  // Set back to scheduled, the interview keeps its interviewer only while they are still an active member:
  // a removal unassigns the scheduled interviews only, so a completed one may still name a removed member.
  if (data.status === 'scheduled') {
    setClauses.push(`interviewer_id = CASE WHEN EXISTS (SELECT 1 FROM users u WHERE u.id = interviews.interviewer_id AND u.company_id = interviews.company_id AND u.status = 'active') THEN interviewer_id END`)
  }
  if (data.meeting_notes !== undefined) { setClauses.push('meeting_notes = ?'); params.push(data.meeting_notes) }
  if (data.email_sent_at !== undefined) { setClauses.push('email_sent_at = ?'); params.push(data.email_sent_at) }
  if (data.reminder_sent_at !== undefined) { setClauses.push('reminder_sent_at = ?'); params.push(data.reminder_sent_at) }

  if (setClauses.length === 0) {
    return getInterview(db, id, companyId)
  }

  params.push(id, companyId)

  // A cancelled interview keeps its status: both people were told (SYN-110).
  // The statement decides, so a cancel that lands after it cannot turn a write into a refusal.
  const keepCancelled = data.status !== undefined ? ` AND status != 'cancelled'` : ''
  const res = await db
    .prepare(`UPDATE interviews SET ${setClauses.join(', ')} WHERE id = ? AND company_id = ?${keepCancelled}`)
    .bind(...params)
    .run()

  const row = await getInterview(db, id, companyId)
  if (keepCancelled && res.meta.changes === 0 && row?.status === 'cancelled') throw new AppError('This interview was cancelled.', 409)
  return row
}

/**
 * Cancels a scheduled interview, or moves it (SYN-110). One statement each,
 * and only from the state the caller read — still `scheduled`, still at
 * `from` — so of two requests at once one changes it and the other gets null.
 * Null also for another company's interview. With `audit`, its row is built on
 * the UPDATE's own condition and goes in the UPDATE's batch (SYN-172).
 */
export async function cancelInterview(
  db: D1Database,
  id: string,
  companyId: string,
  audit?: (when: When) => D1PreparedStatement,
): Promise<InterviewRow | null> {
  const scheduled = "id = ? AND company_id = ? AND status = 'scheduled'"
  const res = await runWithAudit<InterviewRow>(
    db,
    db.prepare(`UPDATE interviews SET status = 'cancelled' WHERE ${scheduled} RETURNING *`).bind(id, companyId),
    audit?.({ sql: `EXISTS (SELECT 1 FROM interviews WHERE ${scheduled})`, binds: [id, companyId] }),
  )
  return res.results[0] ?? null
}

export async function rescheduleInterview(
  db: D1Database,
  id: string,
  companyId: string,
  from: string,
  to: { scheduled_at: string; timezone?: string; duration_minutes?: number },
  audit?: (when: When) => D1PreparedStatement,
): Promise<InterviewRow | null> {
  const atFrom = "id = ? AND company_id = ? AND status = 'scheduled' AND scheduled_at = ?"
  const res = await runWithAudit<InterviewRow>(
    db,
    db.prepare(
      `UPDATE interviews
          SET scheduled_at = ?, timezone = COALESCE(?, timezone), duration_minutes = COALESCE(?, duration_minutes)
        WHERE ${atFrom}
       RETURNING *`,
    ).bind(to.scheduled_at, to.timezone ?? null, to.duration_minutes ?? null, id, companyId, from),
    audit?.({ sql: `EXISTS (SELECT 1 FROM interviews WHERE ${atFrom})`, binds: [id, companyId, from] }),
  )
  return res.results[0] ?? null
}

/**
 * Sets the interviewer of a scheduled interview (SYN-166), only from the state the caller read: still `scheduled`,
 * still with the member and the invited address that were read, and `to` still an active member of the company.
 * The invited address is cleared: it no longer runs the interview. One batch with the audit row, which is built on
 * the UPDATE's own condition. Null when anything of that changed meanwhile.
 */
export async function assignInterviewer(
  db: D1Database,
  id: string,
  companyId: string,
  to: string,
  from: { interviewer_id: string | null; interviewer_email: string | null },
  audit: (when: When) => D1PreparedStatement,
): Promise<InterviewRow | null> {
  const unchanged = `id = ? AND company_id = ? AND status = 'scheduled' AND interviewer_id IS ? AND interviewer_email IS ?
    AND EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.company_id = ? AND u.status = 'active')`
  const binds = [id, companyId, from.interviewer_id, from.interviewer_email, to, companyId]
  const res = await runWithAudit<InterviewRow>(
    db,
    db.prepare(`UPDATE interviews SET interviewer_id = ?, interviewer_email = NULL WHERE ${unchanged} RETURNING *`).bind(to, ...binds),
    audit({ sql: `EXISTS (SELECT 1 FROM interviews WHERE ${unchanged})`, binds }),
  )
  return res.results[0] ?? null
}

// ── Interview Feedback ────────────────────────────────────────────────────────

export async function createFeedback(
  db: D1Database,
  data: {
    interview_id: string
    interviewer_id: string
    technical_score: number
    communication_score: number
    problem_solving_score: number
    culture_score: number
    strengths?: string
    weaknesses?: string
    notes?: string
    recommendation: string
  }
): Promise<InterviewFeedbackRow> {
  const id = nanoid()
  const now = new Date().toISOString()

  // One batch: the feedback only while the interview is not cancelled — a
  // cancel can land after the route read the status (SYN-110) — and the
  // interview marked completed only from scheduled.
  let inserted: number
  try {
    const [insert] = await db.batch([db
      .prepare(
        `INSERT INTO interview_feedback (
          id, interview_id, interviewer_id, technical_score, communication_score,
          problem_solving_score, culture_score, strengths, weaknesses, notes,
          recommendation, ai_summary, created_at
        ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?
           WHERE EXISTS (SELECT 1 FROM interviews WHERE id = ?2 AND status != 'cancelled')`
      )
      .bind(
        id,
        data.interview_id,
        data.interviewer_id,
        data.technical_score,
        data.communication_score,
        data.problem_solving_score,
        data.culture_score,
        data.strengths ?? null,
        data.weaknesses ?? null,
        data.notes ?? null,
        data.recommendation,
        now
      ),
      db.prepare(`UPDATE interviews SET status = 'completed' WHERE id = ? AND status = 'scheduled'`).bind(data.interview_id),
    ])
    inserted = insert.meta.changes
  } catch (err) {
    // UNIQUE(interview_id, interviewer_id): one feedback per interview and person.
    // Nothing was written, so the interview and the candidate stay as they are (SYN-090).
    if (/UNIQUE constraint failed/i.test(err instanceof Error ? err.message : String(err))) {
      throw new AppError('You have already sent feedback for this interview.', 409)
    }
    throw err
  }
  if (inserted === 0) throw new AppError('This interview was cancelled.', 409)

  const row = await db
    .prepare('SELECT * FROM interview_feedback WHERE id = ? LIMIT 1')
    .bind(id)
    .first<InterviewFeedbackRow>()

  if (!row) throw new AppError('Failed to retrieve created feedback', 500)
  return row
}

export async function getFeedback(
  db: D1Database,
  interviewId: string
): Promise<InterviewFeedbackRow | null> {
  return db
    .prepare('SELECT * FROM interview_feedback WHERE interview_id = ? LIMIT 1')
    .bind(interviewId)
    .first<InterviewFeedbackRow>()
}
