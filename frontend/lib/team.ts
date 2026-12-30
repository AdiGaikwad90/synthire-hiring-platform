import type { TeamInvitation, TeamMember } from './api'
import { can, INVITE_NEEDS, type Permission } from './permissions'
import { ROLES } from './roles'
import { plural } from './utils'

type Viewer = Parameters<typeof can>[0]

/** The roles the viewer may invite, as the permission map says. */
export const invitableRoles = (viewer: Viewer): string[] => ROLES.filter((r) => can(viewer, INVITE_NEEDS[r]))

/** An invitation for a role this screen does not know needs `team.manage`. */
export function invitationActions(viewer: Viewer, invitation: TeamInvitation): { sendAgain: boolean; withdraw: boolean } {
  const needs: Permission = Object.hasOwn(INVITE_NEEDS, invitation.role) ? INVITE_NEEDS[invitation.role as keyof typeof INVITE_NEEDS] : 'team.manage'
  const allowed = can(viewer, needs)
  return { sendAgain: allowed, withdraw: allowed }
}

/** `you` is the viewer's user id. */
export function memberActions(viewer: Viewer, you: string, member: TeamMember): { changeRole: boolean; remove: boolean; restore: boolean } {
  const manage = can(viewer, 'team.manage')
  const active = member.status === 'active'
  const other = member.id !== you
  return { changeRole: manage && other && active, remove: manage && other && active, restore: manage && member.status === 'removed' }
}

/** What the schedule form says under a typed address that belongs to a removed member (the API's 422 says the same). */
export const REMOVED_MEMBER_NOTE = 'This person was removed from your team.'

/** The members who can be named as interviewer: active ones, of every role. */
export const assignableMembers = (members: TeamMember[]): TeamMember[] => members.filter((m) => m.status === 'active')

/** An invitation is strong when its role needs `team.manage` to invite; a role this screen does not know counts as strong. */
const isStrong = (role: string): boolean => !Object.hasOwn(INVITE_NEEDS, role) || INVITE_NEEDS[role as keyof typeof INVITE_NEEDS] === 'team.manage'

/** What the confirm step of a removal says: the interviews that lose their interviewer, the invitations withdrawn and kept. */
export function removalNotice(member: TeamMember, invitations: TeamInvitation[], viewerName: string): string[] {
  const sent = invitations.filter((i) => i.invited_by_id === member.id)
  const withdrawn = sent.filter((i) => isStrong(i.role)).length
  const kept = sent.length - withdrawn
  const lines = [`${member.name} can no longer sign in, and is told by email that ${viewerName} removed them. A page they have open can keep working for up to 15 minutes. Their history stays, and an admin can bring them back.`]
  if (member.scheduled_interviews > 0)
    lines.push(`${plural(member.scheduled_interviews, 'scheduled interview')} will have no interviewer ("Not assigned"). Assign each one to someone else.`)
  if (withdrawn > 0) lines.push(`${plural(withdrawn, 'invitation')} they sent for a role that only an admin can invite will be withdrawn.`)
  if (kept > 0) lines.push(`${plural(kept, 'invitation')} they sent for an interviewer will stay open.`)
  return lines
}
