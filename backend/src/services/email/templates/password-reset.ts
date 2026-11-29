import type { PasswordResetTemplateData } from '../../../types/email'
import { escapeHtml, safeHref } from '../../../utils/html'

export function renderPasswordReset(data: PasswordResetTemplateData): { subject: string; html: string } {
  const subject = 'Reset your Synthire password'
  const resetUrl = safeHref(data.resetUrl)

  const html = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
  <div style="background: linear-gradient(135deg, #6366F1, #3B82F6); padding: 24px 32px; border-radius: 8px 8px 0 0;">
    <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700;">Synthire</h1>
    <p style="color: #C7D2FE; margin: 4px 0 0; font-size: 14px;">Interview Management Platform</p>
  </div>
  <div style="padding: 32px;">
    <h2 style="color: #111827; font-size: 22px; margin: 0 0 8px;">Reset your password</h2>
    <p style="color: #374151; font-size: 15px; line-height: 1.6; margin: 0 0 16px;">
      Hi ${escapeHtml(data.name)}, someone asked to reset the password of your Synthire account. Use the button to choose a new one.
    </p>
    <a href="${resetUrl}" style="display: inline-block; background: #6366F1; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; margin: 8px 0 16px;">Choose a new password</a>
    <p style="color: #6B7280; font-size: 13px; margin: 0 0 8px;">The link works once and expires in ${escapeHtml(data.expiresInMinutes)} minutes. Using it signs you out everywhere else.</p>
    <p style="color: #9CA3AF; font-size: 13px; margin: 16px 0 0;">If the button doesn't work, copy and paste this link: <a href="${resetUrl}" style="color: #6366F1;">${escapeHtml(data.resetUrl)}</a></p>
    <p style="color: #9CA3AF; font-size: 13px; margin: 8px 0 0;">If you did not ask for this, ignore this email — your password stays as it is.</p>
  </div>
  <div style="padding: 16px 32px; background: #F9FAFB; border-radius: 0 0 8px 8px; text-align: center;">
    <p style="color: #6B7280; font-size: 12px; margin: 0;">&copy; Synthire</p>
  </div>
</div>`.trim()

  return { subject, html }
}
