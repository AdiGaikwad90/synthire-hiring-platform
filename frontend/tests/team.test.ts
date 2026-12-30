import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { invitableRoles, memberActions, invitationActions, removalNotice, assignableMembers } from '@/lib/team'
import type { TeamInvitation, TeamMember } from '@/lib/api'
import { ROOT } from './source-files'
import { ROLE_DECISION } from './role-decision'

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const admin = { permissions: { 'team.manage': 'company', 'team.invite_interviewer': 'company' } }
const recruiter = { permissions: { 'team.invite_interviewer': 'company' } }
const interviewer = { permissions: { 'account.self': 'self' } }

const member = (over: Partial<TeamMember> = {}): TeamMember =>
  ({ id: 'm1', name: 'Ana Ruiz', email: 'a@x.co', role: 'recruiter', status: 'active', created_at: '2026-01-01', removed_at: null, scheduled_interviews: 0, ...over })
const invitation = (role: string): TeamInvitation =>
  ({ id: 'i1', email: 'b@x.co', role, created_at: '2026-01-01', expires_at: '2026-01-08', expired: false, invited_by_name: null, invited_by_id: 'u1' })

describe('invitableRoles', () => {
  it('is all three with team.manage, interviewer only without it, and none without team.invite_interviewer', () => {
    expect(invitableRoles(admin)).toEqual(['interviewer', 'recruiter', 'admin'])
    expect(invitableRoles(recruiter)).toEqual(['interviewer'])
    expect(invitableRoles(interviewer)).toEqual([])
  })
  it('is empty for no user and for a user saved before the release', () => {
    for (const v of [null, undefined, {}, { permissions: null }]) expect(invitableRoles(v as never), JSON.stringify(v)).toEqual([])
  })
})

describe('memberActions', () => {
  it('lets an admin change and remove another active member, not restore', () => {
    expect(memberActions(admin, 'me', member())).toEqual({ changeRole: true, remove: true, restore: false })
  })
  it('gives no action on the viewer\'s own row', () => {
    expect(memberActions(admin, 'm1', member())).toEqual({ changeRole: false, remove: false, restore: false })
  })
  it('on a removed row: no role change, no remove, restore only', () => {
    expect(memberActions(admin, 'me', member({ status: 'removed' }))).toEqual({ changeRole: false, remove: false, restore: true })
  })
  it('gives nothing without team.manage, for no user, or for a user with no permissions', () => {
    for (const v of [recruiter, interviewer, null, {}])
      expect(memberActions(v as never, 'me', member()), JSON.stringify(v)).toEqual({ changeRole: false, remove: false, restore: false })
    expect(memberActions(recruiter, 'me', member({ status: 'removed' })).restore).toBe(false)
  })
})

describe('invitationActions', () => {
  it('without team.manage only an interviewer invitation can be sent again or withdrawn', () => {
    expect(invitationActions(recruiter, invitation('interviewer'))).toEqual({ sendAgain: true, withdraw: true })
    expect(invitationActions(recruiter, invitation('recruiter'))).toEqual({ sendAgain: false, withdraw: false })
    expect(invitationActions(recruiter, invitation('admin'))).toEqual({ sendAgain: false, withdraw: false })
  })
  it('with team.manage every invitation, and a role that is not known needs team.manage', () => {
    for (const r of ['interviewer', 'recruiter', 'admin', 'owner']) expect(invitationActions(admin, invitation(r)), r).toEqual({ sendAgain: true, withdraw: true })
    expect(invitationActions(recruiter, invitation('owner'))).toEqual({ sendAgain: false, withdraw: false })
    expect(invitationActions(recruiter, invitation('toString'))).toEqual({ sendAgain: false, withdraw: false })
  })
  it('gives nothing for no user or a user with no permissions', () => {
    for (const v of [null, undefined, {}, interviewer]) expect(invitationActions(v as never, invitation('interviewer')), JSON.stringify(v)).toEqual({ sendAgain: false, withdraw: false })
  })
})

describe('the team screen', () => {
  it('takes its controls from lib/team.ts and never tests a role name', () => {
    const screen = read('components/(recruiter)/TeamSettings.tsx')
    const lib = read('lib/team.ts')
    for (const src of [screen, lib]) {
      expect(src).not.toMatch(ROLE_DECISION)
      expect(src).not.toMatch(/['"](admin|recruiter|interviewer)['"]/)
    }
    expect(screen).toMatch(/invitableRoles\(/)
    expect(screen).toMatch(/memberActions\(/)
    expect(screen).toMatch(/invitationActions\(/)
  })
  it('draws no stray blank lines', () => {
    expect(read('components/(recruiter)/TeamSettings.tsx')).not.toMatch(/\n\n\n/)
  })
  it('the accept page names the invitation\'s role', () => {
    const src = read('components/(auth)/AcceptInvite.tsx')
    expect(src).not.toMatch(/as an interviewer/)
    expect(src).toMatch(/roleName\(invitation\.role\)/)
  })
})

describe('removalNotice', () => {
  const sent = (role: string, by: string | null = 'm1'): TeamInvitation => ({ ...invitation(role), id: `${role}-${by}`, invited_by_id: by })
  const notice = (m: TeamMember, inv: TeamInvitation[]) => removalNotice(m, inv, 'Vera Viewer')
  it('0 interviews and 0 invitations gives the one base line; 1 and 3 interviews use the right number and word', () => {
    expect(notice(member(), [])).toHaveLength(1)
    expect(notice(member({ scheduled_interviews: 1 }), [])[1]).toMatch(/^1 scheduled interview will/)
    expect(notice(member({ scheduled_interviews: 3 }), [])[1]).toMatch(/^3 scheduled interviews will/)
  })
  it('the base line says the member is told by email, by the viewer, and that an open page works for up to 15 minutes', () => {
    const [base] = notice(member(), [])
    expect(base).toMatch(/^Ana Ruiz can no longer sign in, and is told/)
    expect(base).toMatch(/told by email that Vera Viewer removed them/)
    expect(base).toMatch(/page they have open can keep working for up to 15 minutes/)
    expect(base).toMatch(/an admin can bring them back/)
  })
  it('counts only the pending invitations this member sent, strong ones as withdrawn and interviewer ones as kept', () => {
    const lines = notice(member(), [sent('admin'), sent('recruiter'), sent('interviewer'), sent('admin', 'other'), sent('interviewer', null)])
    expect(lines).toHaveLength(3)
    expect(lines[1]).toMatch(/^2 invitations they sent for a role that only an admin can invite will be withdrawn\.$/)
    expect(lines[2]).toMatch(/^1 invitation .* stay open/)
  })
  it('counts an invitation for a role this screen does not know as strong', () => {
    const lines = notice(member(), [sent('owner')])
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatch(/^1 invitation .* withdrawn/)
  })
})

describe('assignableMembers', () => {
  it('leaves removed members out and keeps every role', () => {
    const all = [member({ id: 'a', role: 'admin' }), member({ id: 'r', role: 'recruiter' }), member({ id: 'i', role: 'interviewer' }), member({ id: 'x', status: 'removed' })]
    expect(assignableMembers(all).map((m) => m.id)).toEqual(['a', 'r', 'i'])
  })
})

describe('the assign control and the removal screens', () => {
  it('the assign control is offered by permission and only for a scheduled interview', () => {
    for (const f of ['components/(interviewer)/InterviewConduct.tsx', 'components/(recruiter)/InterviewList.tsx'])
      expect(read(f), f).toMatch(/can\(user, ['"]interviews\.schedule['"]\) && (interview|iv)\.status === ['"]scheduled['"] && (<>)?<AssignInterviewer/)
  })
  it('the dialog sends the interviewer alone, shows the API message and stays open on a failure', () => {
    const src = read('components/shared/AssignInterviewer.tsx')
    expect(src).toMatch(/onError: \(e\) => setError\(apiErrorMessage/)
    expect(src).toMatch(/onSuccess: [^\n]*onClose\(\)/)
    expect(src).toMatch(/options\.length === 0 && [\s\S]*?Nobody else is on your team yet\./)
    expect(read('lib/api.ts')).toMatch(/JSON\.stringify\(\{ interviewer_id: interviewerId \}\)/)
  })
  it('the team page removes and brings back behind a confirm step, and lists the removed', () => {
    const src = read('components/(recruiter)/TeamSettings.tsx')
    expect(src).toMatch(/removalNotice\(removing/)
    // The invitations withdrawn by a removal stay withdrawn after "Bring back", and the dialog says so.
    expect(src).toMatch(/invitations that were withdrawn when they were removed stay withdrawn/)
    // Each row's buttons name the row, like the role control beside them.
    expect(src).toMatch(/aria-label=\{`Remove \$\{m\.name\}`\}/)
    expect(src).toMatch(/aria-label=\{`Bring back \$\{m\.name\}`\}/)
    // A 403 closes the dialog and the API's sentence is a toast; a 409 or 404 keeps it open with the sentence.
    // Remove and restore share one handler, so the check is there once.
    expect(src.match(/isForbidden\(err\)/g)).toHaveLength(1)
    // ...and both the removal and the restore go through that handler.
    expect(src.match(/confirmMember\((removing|restoring),/g)).toHaveLength(2)
    expect(src).toMatch(/actions\.remove &&/)
    expect(src).toMatch(/Bring back/)
    expect(src).toMatch(/removedMembers\.length > 0/)
    expect(src).toMatch(/href="\/interviews"/)
  })
  it('the assign buttons name the candidate of their row', () => {
    expect(read('components/shared/AssignInterviewer.tsx')).toMatch(/aria-label=\{label \? `\$\{text\} for \$\{label\}` : undefined\}/)
    expect(read('components/(recruiter)/InterviewList.tsx')).toMatch(/<AssignInterviewer interview=\{iv\} size="sm" label=\{iv\.candidate_name \?\? undefined\}/)
  })
  it('the schedule form says a removed member was removed and does not promise an invitation', () => {
    expect(read('components/(recruiter)/ScheduleModal.tsx')).toMatch(/removedInterviewer[\s\S]*?REMOVED_MEMBER_NOTE/)
  })
  it('the interviewer preview claims no email for a removed member, with the same sentence as the hint', () => {
    const src = read('components/(recruiter)/ScheduleModal.tsx')
    const preview = src.slice(src.indexOf("previewTab === 'interviewer' &&"))
    expect(preview).toMatch(/removedInterviewer \? \([\s\S]*?REMOVED_MEMBER_NOTE[\s\S]*?\) : invitesInterviewer/)
    expect(src.match(/REMOVED_MEMBER_NOTE\}/g)).toHaveLength(2)
    expect(src).toMatch(/\{interviewerEmail && !removedInterviewer && <Badge/)
    expect(read('lib/team.ts')).toMatch(/REMOVED_MEMBER_NOTE = 'This person was removed from your team\.'/)
  })
})
