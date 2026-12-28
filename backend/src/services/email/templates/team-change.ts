import type { TeamChangeTemplateData } from '../../../types/email'
import { escapeHtml, safeHref } from '../../../utils/html'
import { frame } from './email-change'

/** SYN-166 — to a member whose place on the team was changed. The sentence names the company and who made the change, nothing else about it. */
export function renderTeamChange(data: TeamChangeTemplateData): { subject: string; html: string } {
  const company = escapeHtml(data.companyName)
  const by = `${escapeHtml(data.actorName)} made the change.`
  const [subject, heading, text] = {
    role_changed: [
      `Your role at ${data.companyName} on Synthire changed`, 'Your role changed',
      `Your role at ${company} on Synthire changed from ${escapeHtml(data.fromRole)} to ${escapeHtml(data.toRole)}. ${by}`,
    ],
    removed: [
      `You were removed from ${data.companyName} on Synthire`, 'You were removed from the team',
      `Your account at ${company} on Synthire was removed by ${escapeHtml(data.actorName)}. You can no longer sign in. If this is a mistake, speak to an admin of your company.`,
    ],
    restored: [
      `You are back on ${data.companyName} on Synthire`, 'You are back on the team',
      `You were brought back to ${company} on Synthire. You can sign in again. ${by}`,
    ],
  }[data.change]
  const login = data.change === 'restored' && data.loginUrl
    ? `\n    <a href="${safeHref(data.loginUrl)}" style="display: inline-block; background: #6366F1; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; margin: 8px 0 0;">Sign in</a>`
    : ''
  return {
    subject,
    html: frame(`
    <h2 style="color: #111827; font-size: 22px; margin: 0 0 8px;">${heading}</h2>
    <p style="color: #374151; font-size: 15px; line-height: 1.6; margin: 0 0 8px;">Hi ${escapeHtml(data.name)},</p>
    <p style="color: #374151; font-size: 15px; line-height: 1.6; margin: 0 0 16px;">${text}</p>${login}`),
  }
}
