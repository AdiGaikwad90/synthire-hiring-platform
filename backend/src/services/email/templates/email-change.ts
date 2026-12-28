import type { EmailChangeTemplateData, EmailChangedTemplateData } from '../../../types/email'
import { escapeHtml, safeHref } from '../../../utils/html'

/** The frame every account email shares (as password-reset.ts). */
export function frame(body: string): string {
  return `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
  <div style="background: linear-gradient(135deg, #6366F1, #3B82F6); padding: 24px 32px; border-radius: 8px 8px 0 0;">
    <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700;">Synthire</h1>
    <p style="color: #C7D2FE; margin: 4px 0 0; font-size: 14px;">Interview Management Platform</p>
  </div>
  <div style="padding: 32px;">${body}
  </div>
  <div style="padding: 16px 32px; background: #F9FAFB; border-radius: 0 0 8px 8px; text-align: center;">
    <p style="color: #6B7280; font-size: 12px; margin: 0;">&copy; Synthire</p>
  </div>
</div>`.trim()
}

/** SYN-091 — to the NEW address: the address changes only when this link is opened. */
export function renderEmailChange(data: EmailChangeTemplateData): { subject: string; html: string } {
  const confirmUrl = safeHref(data.confirmUrl)
  return {
    subject: 'Confirm your new Synthire sign-in address',
    html: frame(`
    <h2 style="color: #111827; font-size: 22px; margin: 0 0 8px;">Confirm your new address</h2>
    <p style="color: #374151; font-size: 15px; line-height: 1.6; margin: 0 0 16px;">
      Hi ${escapeHtml(data.name)}, someone asked to make ${escapeHtml(data.newEmail)} the sign-in address of a Synthire account. Use the button to confirm it. Until then the account keeps its old address.
    </p>
    <a href="${confirmUrl}" style="display: inline-block; background: #6366F1; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; margin: 8px 0 16px;">Confirm my new address</a>
    <p style="color: #6B7280; font-size: 13px; margin: 0 0 8px;">The link works once and expires in ${escapeHtml(data.expiresInMinutes)} minutes.</p>
    <p style="color: #9CA3AF; font-size: 13px; margin: 16px 0 0;">If the button doesn't work, copy and paste this link: <a href="${confirmUrl}" style="color: #6366F1;">${escapeHtml(data.confirmUrl)}</a></p>
    <p style="color: #9CA3AF; font-size: 13px; margin: 8px 0 0;">If you did not ask for this, ignore this email — nothing changes.</p>`),
  }
}

/** SYN-091 — to the OLD address, once the change is made: a change nobody asked for must not go unseen. */
export function renderEmailChanged(data: EmailChangedTemplateData): { subject: string; html: string } {
  return {
    subject: 'Your Synthire sign-in address was changed',
    html: frame(`
    <h2 style="color: #111827; font-size: 22px; margin: 0 0 8px;">Your sign-in address was changed</h2>
    <p style="color: #374151; font-size: 15px; line-height: 1.6; margin: 0 0 16px;">
      Hi ${escapeHtml(data.name)}, your Synthire account now signs in with ${escapeHtml(data.newEmail)}. This address no longer signs in.
    </p>
    <p style="color: #6B7280; font-size: 13px; margin: 0;">If you did not make this change, contact your company's Synthire admin at once.</p>`),
  }
}
