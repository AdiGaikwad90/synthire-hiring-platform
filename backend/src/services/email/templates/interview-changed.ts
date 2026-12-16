import type { InterviewCancelledTemplateData, InterviewRescheduledTemplateData } from '../../../types/email'
import { escapeHtml, safeHref } from '../../../utils/html'
import { formatInterviewTime } from '../../../utils/dates'

/**
 * SYN-110 — an interview was cancelled or moved. Both people who were told of
 * it hear of the change: the candidate, at the address the invitation went to,
 * and the interviewer. Every value is escaped; links go through safeHref().
 */

const row = (label: string, value: string) =>
  `<p style="color: #374151; margin: 8px 0;"><strong>${label}:</strong> ${value}</p>`

function layout(data: InterviewCancelledTemplateData, heading: string, intro: string, rows: string[], after: string): string {
  const unsubscribeUrl = `${safeHref(data.frontendUrl)}/unsubscribe`
  return `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
  <div style="background: linear-gradient(135deg, #6366F1, #3B82F6); padding: 24px 32px; border-radius: 8px 8px 0 0;">
    <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700;">Synthire</h1>
    <p style="color: #C7D2FE; margin: 4px 0 0; font-size: 14px;">Interview Management Platform</p>
  </div>
  <div style="padding: 32px;">
    <h2 style="color: #111827; font-size: 22px; margin: 0 0 8px;">${heading}</h2>
    <p style="color: #6B7280; font-size: 14px; margin: 0 0 24px;">${intro}</p>
    <div style="border: 1px solid #E5E7EB; border-radius: 8px; padding: 20px; margin: 16px 0;">
      ${rows.join('\n      ')}
    </div>
    ${after}
  </div>
  <div style="padding: 16px 32px; background: #F9FAFB; border-radius: 0 0 8px 8px; text-align: center;">
    <p style="color: #6B7280; font-size: 12px; margin: 0;">
      &copy; Synthire &middot; <a href="${unsubscribeUrl}" style="color: #6B7280;">Unsubscribe</a>
    </p>
  </div>
</div>`.trim()
}

const forWhom = (data: InterviewCancelledTemplateData) => data.recipientRole === 'interviewer'
  ? row('Candidate', escapeHtml(data.candidateName))
  : row('Company', escapeHtml(data.companyName))

export function renderInterviewCancelled(data: InterviewCancelledTemplateData): { subject: string; html: string } {
  const when = escapeHtml(formatInterviewTime(data.scheduledAt, data.timeZone))
  const interviewer = data.recipientRole === 'interviewer'
  const subject = interviewer ? `Interview cancelled: ${data.candidateName}` : `Interview cancelled — ${data.companyName}`
  const intro = interviewer
    ? `Hi ${escapeHtml(data.recipientName)}, the interview below was cancelled. You do not need to do anything.`
    : `Hi ${escapeHtml(data.recipientName)}, your interview below was cancelled. ${escapeHtml(data.companyName)} will contact you if they arrange another time.`
  const html = layout(data, 'Interview cancelled', intro, [
    forWhom(data),
    row('Role', escapeHtml(data.jobTitle)),
    row('Was planned for', when),
  ], '')
  return { subject, html }
}

export function renderInterviewRescheduled(data: InterviewRescheduledTemplateData): { subject: string; html: string } {
  const interviewer = data.recipientRole === 'interviewer'
  const subject = interviewer ? `Interview moved: ${data.candidateName}` : `Interview moved — ${data.companyName}`
  const intro = `Hi ${escapeHtml(data.recipientName)}, ${interviewer ? 'the interview below' : 'your interview below'} has a new time.`
  const link = data.videoLink
    ? row('Video link', `<a href="${safeHref(data.videoLink)}" style="color: #6366F1;">${escapeHtml(data.videoLink)}</a>`)
    : ''
  const after = interviewer
    ? `<a href="${safeHref(data.frontendUrl)}/interviews/${encodeURIComponent(data.interviewId)}" style="display: inline-block; background: #6366F1; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; margin: 16px 0;">Open the interview</a>`
    : ''
  const html = layout(data, 'Interview moved', intro, [
    forWhom(data),
    row('Role', escapeHtml(data.jobTitle)),
    row('New time', escapeHtml(formatInterviewTime(data.scheduledAt, data.timeZone))),
    row('Was', `<s>${escapeHtml(formatInterviewTime(data.previousScheduledAt, data.timeZone))}</s>`),
    row('Duration', `${escapeHtml(data.durationMinutes)} minutes`),
    link,
  ].filter(Boolean), after)
  return { subject, html }
}
