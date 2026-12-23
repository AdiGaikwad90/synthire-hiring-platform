import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { invitableRoles, memberActions, invitationActions } from '@/lib/team'
import type { TeamInvitation, TeamMember } from '@/lib/api'
import { ROOT } from './source-files'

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
  const ROLE_DECISION = /\??\.role\s*[!=]==?|[!=]==?\s*[\w.?]*\.role\b|switch\s*\(\s*[\w.?]*\.role\s*\)|\.includes\(\s*[\w.?]*\.role\s*\)/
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
