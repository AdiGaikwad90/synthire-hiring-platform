import { humanize } from './utils'

/**
 * Words for the email log (SYN-067). The API speaks in codes; a recruiter
 * reads the log to find out what went wrong, and must not have to decode it.
 */
const TYPE_LABELS: Record<string, string> = {
  interview_scheduled: 'Interview invitation',
  interview_reminder: 'Interview reminder',
  interview_cancelled: 'Interview cancelled',
  interview_rescheduled: 'Interview moved',
  feedback_reminder: 'Feedback reminder',
  resume_uploaded: 'Resume processed',
  magic_link: 'Interview assignment',
  team_invite: 'Team invitation',
  password_reset: 'Password reset',
  email_change: 'New address confirmation',
  email_changed: 'Address changed notice',
  team_change: 'Team change notice',
}


export function emailTypeLabel(type: string | null | undefined): string {
  if (!type) return 'Email'
  return TYPE_LABELS[type] ?? humanize(type)
}

export type EmailTone = 'success' | 'danger' | 'warning' | 'neutral'

const STATUS: Record<string, { label: string; tone: EmailTone }> = {
  sent: { label: 'Sent', tone: 'success' },
  delivered: { label: 'Delivered', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  bounced: { label: 'Bounced', tone: 'danger' },
  complained: { label: 'Marked as spam', tone: 'danger' },
  // Closed without a send — a reserved test address. Not a failure, not a delivery.
  skipped: { label: 'Not sent', tone: 'warning' },
  queued: { label: 'Queued', tone: 'neutral' },
}

export function emailStatus(status: string | null | undefined): { label: string; tone: EmailTone } {
  if (!status) return { label: 'Unknown', tone: 'neutral' }
  return STATUS[status] ?? { label: humanize(status), tone: 'neutral' }
}

/** The log's filter tabs. Values are statuses `GET /api/email/logs` accepts; '' is no filter. */
export const EMAIL_LOG_FILTERS = [
  { value: '', label: 'All' },
  { value: 'failed', label: 'Failed' },
  { value: 'skipped', label: 'Not sent' },
  { value: 'sent', label: 'Sent' },
] as const
