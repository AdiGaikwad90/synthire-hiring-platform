import { describe, it, expect } from 'vitest'
import { recruiterReason } from '../../../../src/services/email/reason'

/**
 * SYN-067. The email log is shown to every company's recruiters. The stored
 * error is whatever the email provider answered — written for the operator,
 * and able to carry things a customer must not see (the provider account
 * owner's address, an IP address, the name of a missing key).
 */
describe('recruiterReason — what a recruiter is told about an email that was not delivered', () => {
  it('happy path: an email that was sent has no reason', () => {
    expect(recruiterReason(null)).toBeNull()
    expect(recruiterReason('')).toBeNull()
    expect(recruiterReason('   ')).toBeNull()
  })

  it('positive variants: our own reasons are passed on in plain words', () => {
    expect(recruiterReason('Reserved test address — not sent')).toBe('Reserved test address — not sent')
    expect(recruiterReason('Not a valid email address: "dana@"')).toBe('The address is not a valid email address')
  })

  it('positive variants: each kind of provider failure has its own sentence', () => {
    expect(recruiterReason('brevo: BREVO_API_KEY is not set')).toBe('The email service is not set up correctly')
    expect(recruiterReason('brevo: Key not found')).toBe('The email service is not set up correctly')
    expect(recruiterReason('resend: no response (The operation was aborted due to timeout)')).toBe('The email service did not answer')
    expect(recruiterReason('brevo: HTTP 429')).toBe('The sending limit of the email service was reached')
    expect(recruiterReason('sendgrid: Maximum credits exceeded')).toBe('The sending limit of the email service was reached')
    expect(recruiterReason('brevo: not_enough_credits')).toBe('The sending limit of the email service was reached')
    expect(recruiterReason('brevo: HTTP 500')).toBe('The email service refused the send')
  })

  it('boundaries: two providers tried, joined with "; " — the first reason decides', () => {
    expect(recruiterReason('brevo: HTTP 429; resend: RESEND_API_KEY is not set')).toBe('The sending limit of the email service was reached')
  })

  it('invalid input: anything this function does not recognise is a refusal, never the raw text', () => {
    for (const raw of ['resend: something nobody has seen before', 'x', '{"weird":true}']) {
      expect(recruiterReason(raw), raw).toBe('The email service refused the send')
    }
  })

  // The texts providers really send. None of what is in them may come out.
  it('hostile: an address, an IP or a key name in the provider\'s answer never reaches the recruiter', () => {
    const answers = [
      'resend: You can only send testing emails to your own email address (owner.of.account@gmail.com). To send emails to other recipients, please verify a domain.',
      'brevo: We have detected you are using an unrecognised IP address 203.0.113.77. If you performed this action make sure to add the new IP address in this link',
      'brevo: BREVO_API_KEY is not set',
      'resend: API key is invalid: re_123456789',
    ]
    for (const raw of answers) {
      const said = recruiterReason(raw)!
      for (const secret of ['owner.of.account@gmail.com', '203.0.113.77', 'BREVO_API_KEY', 're_123456789', 'verify a domain']) {
        expect(said, `${raw} → ${said}`).not.toContain(secret)
      }
    }
  })
})
