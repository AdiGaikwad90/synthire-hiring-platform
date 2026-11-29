/**
 * What a recruiter is told about an email that was not delivered (SYN-067).
 *
 * The stored `error_message` is the provider's answer, kept for the operator.
 * It is not fit to show a customer: it can name the provider account's owner,
 * an IP address or a missing key. The email log is read by every company's
 * recruiters, so they get one of a few fixed sentences instead — never the
 * raw text. Something unrecognised is "refused".
 */
export function recruiterReason(errorMessage: string | null | undefined): string | null {
  const raw = (errorMessage ?? '').trim()
  if (!raw) return null

  // Two providers tried: "brevo: …; resend: …". The first one decides.
  const first = raw.split('; ')[0]

  // Our own texts (services/email/send.ts).
  if (first.startsWith('Reserved test address')) return 'Reserved test address — not sent'
  if (first.startsWith('Not a valid email address')) return 'The address is not a valid email address'

  // The provider's (services/email/http.ts): "<provider>: <NAME> is not set",
  // "<provider>: no response (…)", "<provider>: <its message, or HTTP nnn>".
  if (/\b(429|402)\b|credits|quota|rate limit|sending limit/i.test(first)) return 'The sending limit of the email service was reached'
  if (/ is not set$|key not found/i.test(first)) return 'The email service is not set up correctly'
  if (/: no response \(/.test(first)) return 'The email service did not answer'
  return 'The email service refused the send'
}
