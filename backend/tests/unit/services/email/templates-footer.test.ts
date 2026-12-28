import { describe, it, expect } from 'vitest'
import { renderTemplate } from '../../../../src/services/email/templates'
import type { EmailType, TemplateData } from '../../../../src/types/email'

/**
 * SYN-038 — five email templates ended "© 2025 Synthire", a year typed once
 * and wrong ever since. The two newer templates (team invitation, password
 * reset) never had a year. Every footer now reads "© Synthire": a line with no
 * year cannot go out of date, and the templates stay free of the clock.
 *
 * Templates are Tier C (smoke): each one renders, and this is the one thing
 * checked about what it says.
 */
const base = { frontendUrl: 'https://app.example.com', scheduledAt: '2030-06-12T21:00:00.000Z', timeZone: 'America/Los_Angeles' }
const interview = { ...base, interviewId: 'int_1', candidateName: 'Dana Cho', jobTitle: 'Data Engineer', durationMinutes: 45 }

// One entry per kind of email the app sends; the reminder has a body for each of its two readers.
const EMAILS: [name: string, type: EmailType, data: TemplateData][] = [
  ['interview assignment', 'magic_link', { ...interview, interviewerName: 'Priya Raman' }],
  ['resume uploaded', 'resume_uploaded', {
    ...base, candidateId: 'cand_1', candidateName: 'Dana Cho', jobTitle: 'Data Engineer', jobId: 'job_1',
    overallScore: 82, skillsScore: 80, experienceScore: 85, educationScore: 70, achievementsScore: 60,
  }],
  ['interview invitation', 'interview_scheduled', { ...interview, companyName: 'Acme' }],
  ['feedback reminder', 'feedback_reminder', { ...base, interviewId: 'int_1', interviewerName: 'Priya Raman', candidateName: 'Dana Cho', jobTitle: 'Data Engineer' }],
  ['interview reminder to the interviewer', 'interview_reminder', { ...interview, companyName: 'Acme', recipientRole: 'interviewer', recipientName: 'Priya Raman' }],
  ['interview reminder to the candidate', 'interview_reminder', { ...interview, companyName: 'Acme', recipientRole: 'candidate', recipientName: 'Dana Cho' }],
  ['interview cancelled, to the candidate', 'interview_cancelled', { ...interview, companyName: 'Acme', recipientRole: 'candidate', recipientName: 'Dana Cho' }],
  ['interview cancelled, to the interviewer', 'interview_cancelled', { ...interview, companyName: 'Acme', recipientRole: 'interviewer', recipientName: 'Priya Raman' }],
  ['interview moved, to the candidate', 'interview_rescheduled', { ...interview, companyName: 'Acme', recipientRole: 'candidate', recipientName: 'Dana Cho', previousScheduledAt: '2030-06-10T21:00:00.000Z' }],
  ['interview moved, to the interviewer', 'interview_rescheduled', { ...interview, companyName: 'Acme', recipientRole: 'interviewer', recipientName: 'Priya Raman', previousScheduledAt: '2030-06-10T21:00:00.000Z' }],
  ['team invitation', 'team_invite', { invitationId: 'inv_1', inviteUrl: 'https://app.example.com/invite/t', companyName: 'Acme', inviterName: 'Sam Lee', expiresInDays: 7 }],
  ['password reset', 'password_reset', { resetUrl: 'https://app.example.com/reset-password/t', name: 'Sam Lee', expiresInMinutes: 60 }],
  ['address confirmation', 'email_change', { userId: 'u_1', confirmUrl: 'https://app.example.com/confirm-email/t', name: 'Sam Lee', newEmail: 'sam@new.example.com', expiresInMinutes: 60 }],
  ['address changed notice', 'email_changed', { name: 'Sam Lee', newEmail: 'sam@new.example.com' }],
  ['role changed notice', 'team_change', { change: 'role_changed', name: 'Sam Lee', companyName: 'Acme', actorName: 'Ada Admin', fromRole: 'an interviewer', toRole: 'a recruiter' }],
  ['removed notice', 'team_change', { change: 'removed', name: 'Sam Lee', companyName: 'Acme', actorName: 'Ada Admin' }],
  ['restored notice', 'team_change', { change: 'restored', name: 'Sam Lee', companyName: 'Acme', actorName: 'Ada Admin', loginUrl: 'https://app.example.com/login' }],
]

describe('email footers — no year to go out of date (SYN-038)', () => {
  for (const [name, type, data] of EMAILS) {
    it(`the ${name} email ends "© Synthire", with no year`, () => {
      const { html } = renderTemplate(type, data)

      expect(html).toContain('&copy; Synthire')
      // The interview's own date is in the body, so only the copyright text is read:
      // from the sign (however it is written) to the next tag, no four digits.
      expect(html, 'a year in the copyright text').not.toMatch(/(&copy;|&#169;|©)[^<]*\d{4}/)
    })
  }

  it('covers every kind of email the app sends', () => {
    // A new email type must be added above, or its footer is not checked. The type of `types`
    // is what notices a new one — `npm run typecheck` fails until it is listed here; then this
    // comparison fails until it has an entry in EMAILS.
    const types: Record<EmailType, true> = {
      magic_link: true, resume_uploaded: true, interview_scheduled: true, feedback_reminder: true,
      interview_reminder: true, interview_cancelled: true, interview_rescheduled: true, team_invite: true, password_reset: true, email_change: true, email_changed: true, team_change: true,
    }
    expect(new Set(EMAILS.map(([, type]) => type))).toEqual(new Set(Object.keys(types)))
  })
})
