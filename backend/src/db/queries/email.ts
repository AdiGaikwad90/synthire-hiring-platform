import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import type { When } from './audit'
import { nanoid } from 'nanoid'
import type { EmailType } from '../../types/email'
import type { EmailLogRow, EmailPreferencesRow } from '../../types/db'

interface QueuedEmail {
  /**
   * The company the email is sent for — it is what makes the email show in
   * that company's log (SYN-067). Not optional: every sender has to decide.
   * Null only for an email that belongs to no company.
   */
  companyId: string | null
  recipientEmail: string
  emailType: EmailType
  templateData: Record<string, unknown>
  scheduledFor?: Date
  maxRetries?: number
}

/** The insert that queues an email, not yet run — for a `db.batch` that must queue it with its other writes or not at all. With `when`, it queues only while the condition holds (put it before the change). */
export function queueEmailStatement(db: D1Database, opts: QueuedEmail, when?: When): D1PreparedStatement {
  const cols = 'id, recipient_email, email_type, template_data, scheduled_for, max_retries, company_id'
  const sql = when
    ? `INSERT INTO email_queue (${cols}) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
    : `INSERT INTO email_queue (${cols}) VALUES (?, ?, ?, ?, ?, ?, ?)`
  return db
    .prepare(sql)
    .bind(
      nanoid(),
      opts.recipientEmail,
      opts.emailType,
      JSON.stringify(opts.templateData),
      (opts.scheduledFor ?? new Date()).toISOString(),
      opts.maxRetries ?? 3,
      opts.companyId,
      ...(when?.binds ?? []),
    )
}

/**
 * The emails that name an interview's time (SYN-110): the invitation, the
 * interviewer's link, the reminder and an earlier "Interview moved". Each
 * carries `interviewId` and `scheduledAt`; a cancel or a move makes them untrue.
 */
export const INTERVIEW_TIME_EMAILS: readonly EmailType[] = ['interview_scheduled', 'magic_link', 'interview_reminder', 'interview_rescheduled']
export const STALE_INTERVIEW_EMAIL = 'The interview was cancelled, moved or has taken place — not sent'

/** Why an interviewer's email was not sent: someone else runs the interview now (SYN-166). */
export const NEW_INTERVIEWER_EMAIL = 'The interview has another interviewer now — not sent'

/**
 * SQL, true for a queued email marked as the candidate's: the invitation, or one whose data says `recipientRole: 'candidate'`
 * (the reminder and "Interview moved"). A skip that finds an interviewer's emails by address leaves these alone: a member
 * can hold the address a candidate's emails go to. Never NULL, so `NOT` it is safe.
 */
export const CANDIDATES_EMAIL =
  "(email_type = 'interview_scheduled' OR CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.recipientRole') END IS 'candidate')"

/**
 * SQL, true for a queued email marked as the interviewer's: the link, or one whose data says `recipientRole: 'interviewer'`
 * (the reminder and "Interview moved"). Such an email goes out only while its recipient runs the interview (SYN-166).
 * Never NULL, so `NOT` it is safe.
 */
export const INTERVIEWERS_EMAIL =
  "(email_type = 'magic_link' OR CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.recipientRole') END IS 'interviewer')"

/**
 * The statement that moves a member's unsent interview emails marked as theirs from the address they had to the one
 * they confirmed (SYN-091), while `when` holds: when due, such an email goes out only to the address the member has.
 * The candidate's emails and other types stay. A row queued before migration 0015 has no company.
 */
export function followNewAddressStatement(db: D1Database, e: { companyId: string; from: string; to: string }, when: When): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE email_queue SET recipient_email = ?
        WHERE status = 'pending' AND lower(trim(recipient_email)) = lower(trim(?)) AND (company_id = ? OR company_id IS NULL)
          AND email_type IN (${INTERVIEW_TIME_EMAILS.map(() => '?').join(', ')}) AND ${INTERVIEWERS_EMAIL} AND ${when.sql}`,
    )
    .bind(e.to, e.from, e.companyId, ...INTERVIEW_TIME_EMAILS, ...when.binds)
}

/** Skips the interview's unsent emails of that kind; with `to`, only those to that address (any case) that are not the candidate's. */
async function skipInterviewEmails(db: D1Database, interviewId: string, reason: string, to?: string): Promise<void> {
  await db
    .prepare(
      `UPDATE email_queue SET status = 'skipped', last_error = ?
        WHERE status = 'pending' AND email_type IN (${INTERVIEW_TIME_EMAILS.map(() => '?').join(', ')})
          AND CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.interviewId') END = ?
          ${to === undefined ? '' : `AND lower(recipient_email) = lower(?) AND NOT ${CANDIDATES_EMAIL}`}`,
    )
    .bind(reason, ...INTERVIEW_TIME_EMAILS, interviewId, ...(to === undefined ? [] : [to.trim()]))
    .run()
}

/** Skips the interview's unsent emails of that kind, so a cancel or a move leaves none of the old plan. */
export const skipUnsentInterviewEmails = (db: D1Database, interviewId: string) => skipInterviewEmails(db, interviewId, STALE_INTERVIEW_EMAIL)

/** Skips the interview's unsent emails that name its time and go to one address: the interviewer before a new one (SYN-166). */
export const skipInterviewEmailsTo = (db: D1Database, interviewId: string, address: string) =>
  skipInterviewEmails(db, interviewId, NEW_INTERVIEWER_EMAIL, address)

/**
 * Cuts the interview out of the unsent invitation email that names it, sent to an address invited to run it that
 * no longer does (SYN-166). The invitation and the rest of the email stay. A row whose data is not JSON is left alone.
 */
export async function dropInterviewFromInviteEmail(db: D1Database, companyId: string, address: string, interviewId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE email_queue SET template_data = json_remove(template_data, '$.interview')
        WHERE status = 'pending' AND email_type = 'team_invite' AND company_id = ? AND recipient_email = ?
          AND CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.interview.interviewId') END = ?`,
    )
    .bind(companyId, address.trim().toLowerCase(), interviewId)
    .run()
}

export async function queueEmail(db: D1Database, opts: QueuedEmail): Promise<void> {
  await queueEmailStatement(db, opts).run()
}

export async function logEmail(
  db: D1Database,
  opts: {
    recipientEmail: string
    emailType: string
    subject: string | null
    /** The provider's message id, whichever provider it was (the column predates Brevo). */
    resendMessageId: string | null
    status: 'queued' | 'sent' | 'delivered' | 'bounced' | 'failed' | 'skipped'
    errorMessage: string | null
    companyId?: string
    /** 'brevo' | 'resend'; null when no provider was asked to send. */
    provider?: string | null
  }
): Promise<string> {
  const id = nanoid()
  await db
    .prepare(
      `INSERT INTO email_logs (id, company_id, recipient_email, email_type, resend_message_id, subject, status, error_message, provider, sent_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, CASE WHEN ?7 = 'sent' THEN datetime('now') END, datetime('now'))`
    )
    .bind(
      id,
      opts.companyId ?? null,
      opts.recipientEmail,
      opts.emailType,
      opts.resendMessageId,
      opts.subject,
      opts.status,
      opts.errorMessage,
      opts.provider ?? null
    )
    .run()
  return id
}

/**
 * Claims a webhook message id (SYN-051): true the first time, false for an id
 * already seen. The same batch clears ids older than a day: a captured request
 * older than 5 minutes cannot pass the timestamp check, and the day catches
 * the provider's own retries of a message already processed.
 */
export async function claimWebhookEvent(db: D1Database, id: string): Promise<boolean> {
  const [claim] = await db.batch([
    db.prepare('INSERT INTO webhook_events (id) VALUES (?) ON CONFLICT(id) DO NOTHING RETURNING id').bind(id),
    db.prepare("DELETE FROM webhook_events WHERE received_at < datetime('now', '-1 day')"),
  ])
  return claim.results.length === 1
}

/** Gives a claimed id back, so the provider's retry of a message that failed is processed. */
export async function releaseWebhookEvent(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM webhook_events WHERE id = ?').bind(id).run()
}

export async function updateEmailLogStatus(
  db: D1Database,
  resendMessageId: string,
  updates: {
    status: string
    delivered_at?: string
    bounced_at?: string
    complained_at?: string
  }
): Promise<void> {
  const { status, delivered_at, bounced_at, complained_at } = updates

  if (delivered_at) {
    await db
      .prepare('UPDATE email_logs SET status=?, delivered_at=? WHERE resend_message_id=?')
      .bind(status, delivered_at, resendMessageId)
      .run()
  } else if (bounced_at) {
    await db
      .prepare('UPDATE email_logs SET status=?, bounced_at=? WHERE resend_message_id=?')
      .bind(status, bounced_at, resendMessageId)
      .run()
  } else if (complained_at) {
    await db
      .prepare('UPDATE email_logs SET status=?, complained_at=? WHERE resend_message_id=?')
      .bind(status, complained_at, resendMessageId)
      .run()
  } else {
    await db
      .prepare('UPDATE email_logs SET status=? WHERE resend_message_id=?')
      .bind(status, resendMessageId)
      .run()
  }
}

export async function listEmailLogs(
  db: D1Database,
  companyId: string,
  opts: { type?: string; status?: string; page: number; limit: number }
): Promise<{ items: EmailLogRow[]; total: number }> {
  const { type, status, page, limit } = opts
  const offset = (page - 1) * limit

  const conditions: string[] = ['company_id = ?']
  const params: (string | number)[] = [companyId]

  if (type) {
    conditions.push('email_type = ?')
    params.push(type)
  }
  if (status) {
    conditions.push('status = ?')
    params.push(status)
  }

  const where = conditions.join(' AND ')

  const countResult = await db
    .prepare(`SELECT COUNT(*) as total FROM email_logs WHERE ${where}`)
    .bind(...params)
    .first<{ total: number }>()

  const items = await db
    .prepare(`SELECT * FROM email_logs WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .bind(...params, limit, offset)
    .all<EmailLogRow>()

  return {
    items: items.results,
    total: countResult?.total ?? 0,
  }
}

export async function getUserEmailPreferences(
  db: D1Database,
  userId: string
): Promise<EmailPreferencesRow | null> {
  return db
    .prepare('SELECT * FROM email_preferences WHERE user_id = ?')
    .bind(userId)
    .first<EmailPreferencesRow>()
}

export async function updateUserEmailPreferences(
  db: D1Database,
  userId: string,
  updates: Partial<{
    resume_notifications: boolean
    interview_notifications: boolean
    feedback_notifications: boolean
    reminder_notifications: boolean
  }>
): Promise<EmailPreferencesRow | null> {
  const setClauses: string[] = []
  const params: (number | string)[] = []

  if (updates.resume_notifications !== undefined) {
    setClauses.push('resume_notifications = ?')
    params.push(updates.resume_notifications ? 1 : 0)
  }
  if (updates.interview_notifications !== undefined) {
    setClauses.push('interview_notifications = ?')
    params.push(updates.interview_notifications ? 1 : 0)
  }
  if (updates.feedback_notifications !== undefined) {
    setClauses.push('feedback_notifications = ?')
    params.push(updates.feedback_notifications ? 1 : 0)
  }
  if (updates.reminder_notifications !== undefined) {
    setClauses.push('reminder_notifications = ?')
    params.push(updates.reminder_notifications ? 1 : 0)
  }

  if (setClauses.length === 0) {
    return getUserEmailPreferences(db, userId)
  }

  params.push(userId)
  await db
    .prepare(`UPDATE email_preferences SET ${setClauses.join(', ')} WHERE user_id = ?`)
    .bind(...params)
    .run()

  return getUserEmailPreferences(db, userId)
}
