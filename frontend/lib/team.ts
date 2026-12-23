import type { TeamInvitation, TeamMember } from './api'
import { can, INVITE_NEEDS, type Permission } from './permissions'
import { ROLES } from './roles'

type Viewer = Parameters<typeof can>[0]

/** The roles the viewer may invite, as the permission map says. */
export const invitableRoles = (viewer: Viewer): string[] => ROLES.filter((r) => can(viewer, INVITE_NEEDS[r]))

/** An invitation for a role this screen does not know needs `team.manage`. */
export function invitationActions(viewer: Viewer, invitation: TeamInvitation): { sendAgain: boolean; withdraw: boolean } {
  const needs: Permission = Object.hasOwn(INVITE_NEEDS, invitation.role) ? INVITE_NEEDS[invitation.role as keyof typeof INVITE_NEEDS] : 'team.manage'
  const allowed = can(viewer, needs)
  return { sendAgain: allowed, withdraw: allowed }
}

/** `remove` and `restore` are drawn by a later change; `you` is the viewer's user id. */
export function memberActions(viewer: Viewer, you: string, member: TeamMember): { changeRole: boolean; remove: boolean; restore: boolean } {
  const manage = can(viewer, 'team.manage')
  const active = member.status === 'active'
  const other = member.id !== you
  return { changeRole: manage && other && active, remove: manage && other && active, restore: manage && member.status === 'removed' }
}
