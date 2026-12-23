import type { TeamInviteTemplateData } from '../../../types/email'
import { escapeHtml, safeHref } from '../../../utils/html'
import { formatInterviewTime } from '../../../utils/dates'
import { isRole } from '../../../middleware/permissions'
import { ROLE_NAME, type Role } from '../../../types/auth'

/** What a role is told it will do. A role without a line gets none. */
const ROLE_BLURB: Partial<Record<Role, string>> = {
  interviewer: "You will see the interviews assigned to you, with each candidate's resume, and record your feedback there.",
}

export function renderTeamInvite(data: TeamInviteTemplateData): { subject: string; html: string } {
  const subject = `${data.inviterName} invited you to join ${data.companyName} on Synthire`
  const inviteUrl = safeHref(data.inviteUrl)
  // No role in the data: an email queued before roles existed, which was always for an interviewer.
  const role: Role = isRole(data.roleName) ? data.roleName : 'interviewer'

  // Sent in place of the interview email, so it has to carry the interview's facts.
  const interviewSection = data.interview
    ? `<div style="border: 1px solid #E5E7EB; border-radius: 8px; padding: 16px 20px; margin: 0 0 16px;">
        <p style="color: #111827; font-weight: 600; margin: 0 0 8px;">You have been asked to run an interview</p>
        <p style="color: #374151; margin: 4px 0;"><strong>Candidate:</strong> ${escapeHtml(data.interview.candidateName)}</p>
        <p style="color: #374151; margin: 4px 0;"><strong>Role:</strong> ${escapeHtml(data.interview.jobTitle)}</p>
        <p style="color: #374151; margin: 4px 0;"><strong>Date &amp; Time:</strong> ${escapeHtml(formatInterviewTime(data.interview.scheduledAt, data.interview.timeZone))}</p>
        <p style="color: #374151; margin: 4px 0;"><strong>Duration:</strong> ${escapeHtml(data.interview.durationMinutes)} minutes</p>
        ${data.interview.notes?.trim() ? `<p style="color: #374151; margin: 8px 0 4px;"><strong>Notes from the recruiter:</strong></p>
        <p style="color: #374151; margin: 0;">${escapeHtml(data.interview.notes.trim()).replace(/\r?\n/g, '<br>')}</p>` : ''}
        <p style="color: #6B7280; font-size: 13px; margin: 8px 0 0;">Accept the invitation to see the candidate's resume and the meeting link.</p>
      </div>`
    : ''

  const html = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
  <div style="background: linear-gradient(135deg, #6366F1, #3B82F6); padding: 24px 32px; border-radius: 8px 8px 0 0;">
    <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700;">Synthire</h1>
    <p style="color: #C7D2FE; margin: 4px 0 0; font-size: 14px;">Interview Management Platform</p>
  </div>
  <div style="padding: 32px;">
    <h2 style="color: #111827; font-size: 22px; margin: 0 0 8px;">Join ${escapeHtml(data.companyName)}</h2>
    <p style="color: #374151; font-size: 15px; line-height: 1.6; margin: 0 0 16px;">
      ${escapeHtml(data.inviterName)} invited you to join <strong>${escapeHtml(data.companyName)}</strong> on Synthire as ${ROLE_NAME[role]}.
      ${ROLE_BLURB[role] ?? ''}
    </p>
    ${interviewSection}
    <a href="${inviteUrl}" style="display: inline-block; background: #6366F1; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; margin: 8px 0 16px;">Accept invitation</a>
    <p style="color: #6B7280; font-size: 13px; margin: 0 0 8px;">The link works once and expires in ${escapeHtml(data.expiresInDays)} days. You choose a password when you accept.</p>
    <p style="color: #9CA3AF; font-size: 13px; margin: 16px 0 0;">If the button doesn't work, copy and paste this link: <a href="${inviteUrl}" style="color: #6366F1;">${escapeHtml(data.inviteUrl)}</a></p>
    <p style="color: #9CA3AF; font-size: 13px; margin: 8px 0 0;">If you did not expect this, you can ignore this email — nothing happens until the link is used.</p>
  </div>
  <div style="padding: 16px 32px; background: #F9FAFB; border-radius: 0 0 8px 8px; text-align: center;">
    <p style="color: #6B7280; font-size: 12px; margin: 0;">&copy; Synthire</p>
  </div>
</div>`.trim()

  return { subject, html }
}
