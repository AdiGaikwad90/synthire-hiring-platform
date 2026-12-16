import type { Env } from '../../types/bindings'
import type { EmailQueueRow } from '../../types/db'
import type { EmailType, TemplateData } from '../../types/email'
import { renderTemplate } from './templates'
import { sendEmail, resolveEmailProviders } from './send'
import { EmailSendError } from './http'
import { reportError } from '../observability/report'
import { INTERVIEW_TIME_EMAILS, STALE_INTERVIEW_EMAIL } from '../../db/queries/email'

/** An email held back by a sending limit waits this long, at most this many times (24 h), before using retries. */
const LIMIT_WAIT_MS = 60 * 60 * 1000
const MAX_LIMIT_DEFERRALS = 24

/**
 * `template_data` once a row needs no more sending. An invitation email's link
 * carries a one-time token — a credential — and only its hash may stay in the
 * database, so the link is cut out as soon as the row is closed (SYN-003). A
 * row still to be retried keeps it: it has to be rendered again.
 */
const WITHOUT_CREDENTIAL =
  "CASE WHEN email_type IN ('team_invite', 'password_reset', 'email_change') AND json_valid(template_data) THEN json_remove(template_data, '$.inviteUrl', '$.resetUrl', '$.confirmUrl') ELSE template_data END"

/**
 * An email that names an interview's time — the invitation, the interviewer's
 * link, the reminder a day ahead, an earlier "Interview moved" — can wait in the queue (a retry, a sending
 * limit, a day). By then the interview may be cancelled, moved or over
 * (feedback sent). It goes out only while the interview is still scheduled at
 * the time it names (SYN-110) — checked here, when it is due, so every way an
 * interview changes is covered, including emails queued before this check.
 */
async function interviewStillAsSaid(db: D1Database, data: Record<string, unknown>): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM interviews WHERE id = ? AND status = 'scheduled' AND datetime(scheduled_at) = datetime(?)`)
    .bind(String(data.interviewId ?? ''), String(data.scheduledAt ?? ''))
    .first<{ ok: number }>()
  return row !== null
}

/** `ctx` keeps the Worker alive for the report of a run of failures; without one the report is started and not awaited. */
export async function processEmailQueue(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'> | null = null): Promise<void> {
  // Before claiming anything: a mistyped provider must stop the drain loudly
  // and leave every email pending, not burn each one's retries.
  resolveEmailProviders(env)

  const now = new Date().toISOString()
  const batchSize = parseInt(env.EMAIL_QUEUE_BATCH_SIZE ?? '10', 10)
  const backoffSeconds = parseInt(env.EMAIL_RETRY_BACKOFF_SECONDS ?? '60', 10)

  // Recover emails claimed more than 2 minutes ago that were never completed
  // (handles cron worker crashes mid-processing)
  await env.DB.prepare(
    `UPDATE email_queue SET status = 'pending', claimed_at = NULL
     WHERE status = 'claimed' AND claimed_at < unixepoch() - 120`
  ).run()

  // Atomically claim a batch — single UPDATE...RETURNING ensures no two cron
  // invocations can pick up the same row even if they run concurrently.
  const { results } = await env.DB.prepare(
    `UPDATE email_queue
     SET status = 'claimed', claimed_at = unixepoch()
     WHERE id IN (
       SELECT id FROM email_queue
       WHERE status = 'pending'
         -- datetime() is REQUIRED on both sides. scheduled_for holds a JS
         -- toISOString() value ("2026-09-06T21:18:28.110Z") while
         -- datetime('now') returns "2026-09-06 21:19:28". Comparing them as
         -- raw strings puts 'T' (0x54) after ' ' (0x20), so a row scheduled a
         -- minute ago compares as GREATER than now and is never claimed --
         -- emails only became eligible once the UTC date rolled over.
         AND datetime(scheduled_for) <= datetime('now')
         AND retry_count < max_retries
         AND sent_at IS NULL
         AND failed_at IS NULL
       ORDER BY scheduled_for ASC
       LIMIT ?
     )
     RETURNING *`
  ).bind(batchSize).all<EmailQueueRow>()

  const emails = results ?? []

  if (emails.length === 0) return

  // Emails that failed for good in this run, for a reason that is not the
  // address itself — what a provider outage looks like (SYN-067).
  const lost: string[] = []

  for (const item of emails) {
    try {
      let templateData: Record<string, unknown>
      try {
        templateData = JSON.parse(item.template_data) as Record<string, unknown>
      } catch {
        reportError(env, ctx, new Error('A queued email has template data that is not JSON'), { where: 'scheduled', extra: { task: 'processEmailQueue', emailId: item.id, emailType: item.email_type } })
        await env.DB.prepare("UPDATE email_queue SET failed_at=?, last_error=?, status='failed' WHERE id=?")
          .bind(now, 'Corrupt template_data JSON', item.id).run()
        continue
      }
      if (INTERVIEW_TIME_EMAILS.includes(item.email_type as EmailType) && !(await interviewStillAsSaid(env.DB, templateData))) {
        await env.DB.prepare("UPDATE email_queue SET last_error=?, status='skipped' WHERE id=?").bind(STALE_INTERVIEW_EMAIL, item.id).run()
        continue
      }
      const { subject, html } = renderTemplate(item.email_type as EmailType, templateData as unknown as TemplateData)
      const sentBy = await sendEmail(env, {
        to: item.recipient_email,
        subject,
        html,
        emailType: item.email_type as EmailType,
        // Without it the log row belongs to no company, and no recruiter can see it.
        companyId: item.company_id ?? undefined,
      })
      if (sentBy === null) {
        // Reserved test address: closed without a send, so it is neither "sent" nor a failure.
        await env.DB.prepare(`UPDATE email_queue SET last_error=?, status='skipped', template_data=${WITHOUT_CREDENTIAL} WHERE id=?`)
          .bind('Reserved test address — not sent', item.id).run()
        continue
      }
      await env.DB.prepare(`UPDATE email_queue SET sent_at=?, last_error=NULL, status='sent', template_data=${WITHOUT_CREDENTIAL} WHERE id=?`)
        .bind(now, item.id).run()
    } catch (err) {
      const reason = String(err instanceof Error ? err.message : err)
      const kind = err instanceof EmailSendError ? err.kind : 'other'
      const retries = item.retry_count + 1
      const backoffMs = Math.pow(2, item.retry_count) * backoffSeconds * 1000
      if (kind === 'limit' && item.limit_deferrals < MAX_LIMIT_DEFERRALS) {
        // Every provider is at its limit: wait it out without spending a retry.
        await env.DB.prepare("UPDATE email_queue SET limit_deferrals=limit_deferrals+1, scheduled_for=?, last_error=?, status='pending' WHERE id=?")
          .bind(new Date(Date.now() + LIMIT_WAIT_MS).toISOString(), reason, item.id).run()
      } else if (kind === 'recipient' || retries >= item.max_retries) {
        // A bad address fails the same way every time — retrying it is pointless.
        await env.DB.prepare(`UPDATE email_queue SET failed_at=?, last_error=?, status='failed', template_data=${WITHOUT_CREDENTIAL} WHERE id=?`)
          .bind(now, reason, item.id).run()
        // A mistyped address is the recruiter's to see, in the log. Anything else is ours.
        if (kind !== 'recipient') lost.push(reason)
      } else {
        const retryAt = new Date(Date.now() + backoffMs).toISOString()
        await env.DB.prepare("UPDATE email_queue SET retry_count=?, scheduled_for=?, last_error=?, status='pending' WHERE id=?")
          .bind(retries, retryAt, reason, item.id).run()
      }
    }
  }

  // One report for the run, not one per email: when email stops, it stops for
  // all of them. The reason, never the addresses.
  if (lost.length > 0) {
    // A constant message: one issue in the tracker for "email is failing", however many each run loses.
    reportError(env, ctx, new Error('Emails failed for good in a run of the queue'), {
      where: 'scheduled',
      extra: { task: 'processEmailQueue', failed: lost.length, firstReason: lost[0].slice(0, 300) },
    })
  }
}
