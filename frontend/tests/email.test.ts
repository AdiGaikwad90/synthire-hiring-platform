import { describe, it, expect } from 'vitest'
import { emailTypeLabel, emailStatus, EMAIL_LOG_FILTERS } from '@/lib/email'

/**
 * SYN-067. The email log is shown to recruiters. The API speaks in codes
 * (`interview_scheduled`, `skipped`); the screen must not.
 */
describe('emailTypeLabel — what an email was, in words', () => {
  it('happy path: names every type the backend sends', () => {
    expect(emailTypeLabel('interview_scheduled')).toBe('Interview invitation')
    expect(emailTypeLabel('interview_reminder')).toBe('Interview reminder')
    expect(emailTypeLabel('feedback_reminder')).toBe('Feedback reminder')
    expect(emailTypeLabel('resume_uploaded')).toBe('Resume processed')
    expect(emailTypeLabel('magic_link')).toBe('Interview assignment')
    expect(emailTypeLabel('team_invite')).toBe('Team invitation')
    expect(emailTypeLabel('password_reset')).toBe('Password reset')
    expect(emailTypeLabel('email_change')).toBe('New address confirmation')
    expect(emailTypeLabel('email_changed')).toBe('Address changed notice')
    expect(emailTypeLabel('team_change')).toBe('Team change notice')
  })

  it('invalid / empty: a type this screen does not know is shown readably, never as a raw code or blank', () => {
    expect(emailTypeLabel('weekly_digest')).toBe('Weekly digest')
    for (const v of ['', null, undefined]) expect(emailTypeLabel(v as string), String(v)).toBe('Email')
  })
})

describe('emailStatus — what happened to an email', () => {
  it('happy path: sent and delivered are good news', () => {
    expect(emailStatus('sent')).toEqual({ label: 'Sent', tone: 'success' })
    expect(emailStatus('delivered')).toEqual({ label: 'Delivered', tone: 'success' })
  })

  it('positive variants: failed and bounced are bad news; skipped and queued are neither', () => {
    expect(emailStatus('failed')).toEqual({ label: 'Failed', tone: 'danger' })
    expect(emailStatus('bounced')).toEqual({ label: 'Bounced', tone: 'danger' })
    expect(emailStatus('skipped')).toEqual({ label: 'Not sent', tone: 'warning' })
    expect(emailStatus('queued')).toEqual({ label: 'Queued', tone: 'neutral' })
  })

  // Written by the provider's webhook when the recipient reports the email as spam.
  it('a spam complaint is bad news, in words', () => {
    expect(emailStatus('complained')).toEqual({ label: 'Marked as spam', tone: 'danger' })
  })

  it('invalid / empty: a status this screen does not know is neutral and readable', () => {
    expect(emailStatus('held_back')).toEqual({ label: 'Held back', tone: 'neutral' })
    for (const v of ['', null, undefined]) expect(emailStatus(v as string), String(v)).toEqual({ label: 'Unknown', tone: 'neutral' })
  })
})

describe('EMAIL_LOG_FILTERS', () => {
  it('offers everything first, then the two a recruiter looks for when something went wrong', () => {
    expect(EMAIL_LOG_FILTERS.map((f) => f.value)).toEqual(['', 'failed', 'skipped', 'sent'])
    // Every value but "all" is a status the API accepts (GET /api/email/logs refuses anything else with 422).
    const accepted = ['queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped']
    for (const f of EMAIL_LOG_FILTERS.slice(1)) expect(accepted, f.value).toContain(f.value)
  })
})
