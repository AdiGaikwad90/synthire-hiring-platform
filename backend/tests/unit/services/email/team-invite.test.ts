import { describe, it, expect } from 'vitest'
import { renderTeamInvite } from '../../../../src/services/email/templates/team-invite'
import type { TeamInviteTemplateData } from '../../../../src/types/email'

/**
 * Tier C smoke plus the wording of the role (SYN-166). Invalid input, empty and boundary cases: N/A
 * beyond a role value that is not a role, which reads as an interviewer like an absent one.
 */
const base: TeamInviteTemplateData = { invitationId: 'inv_1', inviteUrl: 'https://app.example.com/invite/t', companyName: 'Acme', inviterName: 'Sam Lee', expiresInDays: 7 }
const SENTENCE = 'You will see the interviews assigned to you'

describe('renderTeamInvite — the role', () => {
  it('names the role, and tells an interviewer what they will see', () => {
    const { html } = renderTeamInvite({ ...base, roleName: 'interviewer' })
    expect(html).toContain('as an interviewer.')
    expect(html).toContain(SENTENCE)
  })

  it('names an admin and a recruiter, with no interviewer sentence', () => {
    const admin = renderTeamInvite({ ...base, roleName: 'admin' }).html
    const recruiter = renderTeamInvite({ ...base, roleName: 'recruiter' }).html
    expect(admin).toContain('as an admin.')
    expect(recruiter).toContain('as a recruiter.')
    expect(admin).not.toContain(SENTENCE)
    expect(recruiter).not.toContain(SENTENCE)
  })

  it('reads as an interviewer, with the sentence, when the data has no role (an email queued before roles) or a value that is not a role', () => {
    for (const roleName of [undefined, 'hiring_manager' as never]) {
      const { html } = renderTeamInvite({ ...base, roleName })
      expect(html, String(roleName)).toContain('as an interviewer.')
      expect(html, String(roleName)).toContain(SENTENCE)
    }
  })
})
