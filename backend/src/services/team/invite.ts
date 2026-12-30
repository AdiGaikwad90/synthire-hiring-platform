import type { D1Database } from '@cloudflare/workers-types'
import { nanoid } from 'nanoid'
import { AppError } from '../../types/api'
import { generateRefreshToken, hashToken } from '../../middleware/auth'
import { canInvite, invitableRoles } from '../../middleware/authorize'
import { ROLE_NAME, type Role } from '../../types/auth'
import { INVITE_NEEDS, inviteNeeds, isRole, rolesWith } from '../../middleware/permissions'
import type { TeamInviteTemplateData } from '../../types/email'
import { queueEmail } from '../../db/queries/email'
import { liveActor } from './members'
import { findUserByEmail } from '../../db/queries/users'
import { countPendingInvitations, findInvitation, invitationSentStatement, upsertInvitationStatement, type InvitationRow } from '../../db/queries/invitations'

/** How long an invitation link works. */
export const INVITE_EXPIRY_DAYS = 7
/** The 409 of an invitation or a withdrawal that the caller's own row, changed in between, no longer allows. */
export const ACCESS_CHANGED = 'Your access changed. Reload the page and try again.'
/** Pending invitations a company can hold — keeps the invite form from being an email cannon. */
export const MAX_PENDING_INVITATIONS = 25

export interface InviteOptions {
  companyId: string
  companyName: string
  email: string
  role: Role
  /** `role` is the inviter's STORED role (P1). */
  invitedBy: { id: string; name: string; role: string }
  frontendUrl: string
  /**
   * The interview this person is being asked to run, when the invitation comes from scheduling one. `interviewId`
   * finds the email again when someone else runs it before it is sent (SYN-166).
   */
  interview?: NonNullable<TeamInviteTemplateData['interview']> & { interviewId: string }
}

/** Why an address cannot be invited: who already holds it. */
export type InviteConflict = 'on_team' | 'removed' | 'other_company'

/** Who already holds an address, or null when it is free to invite. */
export async function inviteConflict(db: D1Database, companyId: string, email: string): Promise<InviteConflict | null> {
  const user = await findUserByEmail(db, email)
  if (!user) return null
  if (user.company_id !== companyId) return 'other_company'
  return user.status === 'removed' ? 'removed' : 'on_team'
}

/**
 * Invites an address into a company with a role: creates (or replaces)
 * the invitation and queues the email with the one-time link. The token exists
 * in that link only; the database keeps its hash. Throws 409 when the address
 * already has an account, or when the company is at its pending limit (SYN-003).
 */
export async function inviteToTeam(
  db: D1Database,
  opts: InviteOptions,
): Promise<InvitationRow> {
  const email = opts.email.trim().toLowerCase()

  if (!canInvite(opts.invitedBy, opts.role)) {
    // That sentence is for an invitation that needs `team.manage`; a caller who may not invite even an interviewer gets the plain one.
    throw new AppError(inviteNeeds(opts.role) === 'team.manage' ? 'Only an admin can invite a recruiter or an admin.' : 'Forbidden: insufficient permissions', 403)
  }

  const conflict = await inviteConflict(db, opts.companyId, email)
  if (conflict === 'on_team') throw new AppError(`${email} is already on your team.`, 409)
  if (conflict === 'removed') throw new AppError(`${email} was removed from your team. An admin can bring them back.`, 409)
  if (conflict === 'other_company') throw new AppError(`${email} already has a Synthire account with another company.`, 409)

  // A new address needs a free slot; sending again to one already invited does not.
  const existing = await findInvitation(db, opts.companyId, email)
  const isPending = existing && !existing.accepted_at && !existing.revoked_at
  // P3: an invitation the caller could not have sent is not theirs to replace (expired ones count: they are still pending).
  const refusedP3 = (role: string) => new AppError(`This address has an invitation as ${isRole(role) ? ROLE_NAME[role] : role} from an admin. Only an admin can send it again.`, 403)
  if (isPending && !canInvite(opts.invitedBy, existing.role)) throw refusedP3(existing.role)
  if (!isPending && (await countPendingInvitations(db, opts.companyId)) >= MAX_PENDING_INVITATIONS) {
    throw new AppError(`Your team has ${MAX_PENDING_INVITATIONS} pending invitations. Withdraw some before inviting more.`, 409)
  }

  const token = generateRefreshToken()
  const { role } = opts
  // The invitation and its audit row (SYN-172) commit together. A replaced invitation keeps its id,
  // and the row reads it from the invitation itself.
  const tokenHash = await hashToken(token)
  const [upserted] = await db.batch([
    upsertInvitationStatement(db, {
      id: nanoid(),
      company_id: opts.companyId,
      email,
      role,
      token_hash: tokenHash,
      invited_by: opts.invitedBy.id,
      expires_at: new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 3600 * 1000).toISOString(),
      inviter_roles: rolesWith(INVITE_NEEDS[role]),
    }, invitableRoles(opts.invitedBy)),
    invitationSentStatement(db, { company_id: opts.companyId, email, role, actor_id: opts.invitedBy.id, token_hash: tokenHash }),
  ])
  const invitation = upserted.results[0] as InvitationRow | undefined
  if (!invitation) {
    // Nothing was written: either an invitation the caller may not replace landed after the read above (P3),
    // or the caller's own row changed (demoted, removed) so it no longer holds what this invitation needs (P2).
    const now = await findInvitation(db, opts.companyId, email)
    if (now && !now.accepted_at && !now.revoked_at && !canInvite(opts.invitedBy, now.role)) throw refusedP3(now.role)
    throw new AppError(ACCESS_CHANGED, 409)
  }

  // An earlier email for this invitation that has not gone out carries a link that just stopped working.
  await dropUnsentInviteEmails(db, invitation.id)
  await queueEmail(db, {
    companyId: opts.companyId,
    recipientEmail: email,
    emailType: 'team_invite',
    templateData: {
      invitationId: invitation.id,
      inviteUrl: `${opts.frontendUrl.replace(/\/+$/, '')}/invite/${token}`,
      companyName: opts.companyName,
      inviterName: opts.invitedBy.name,
      expiresInDays: INVITE_EXPIRY_DAYS,
      roleName: role,
      ...(opts.interview ? { interview: opts.interview } : {}),
    },
  })

  return invitation
}

/**
 * Removes the emails still waiting to be sent for an invitation — after a new
 * link replaced theirs, or the invitation was withdrawn. Sent ones stay as a record.
 */
export async function dropUnsentInviteEmails(db: D1Database, invitationId: string): Promise<void> {
  await db
    .prepare(
      `DELETE FROM email_queue
        WHERE status = 'pending' AND email_type = 'team_invite'
          AND CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.invitationId') END = ?`,
    )
    .bind(invitationId)
    .run()
}

/**
 * For scheduling: makes sure the address has a working invitation. Someone
 * already invited — pending and not expired — is left alone: sending again
 * would replace the link they may already hold, once per interview of a panel.
 * Anyone else is invited (throws like inviteToTeam when that is not possible). The inviter's role is not
 * taken from the caller: the route guards on the token, and the invitation rule (P3) reads the inviter's row, now and only here.
 */
export async function ensureInvited(
  db: D1Database,
  opts: Omit<InviteOptions, 'invitedBy'> & { invitedBy: Omit<InviteOptions['invitedBy'], 'role'> },
): Promise<void> {
  const existing = await findInvitation(db, opts.companyId, opts.email.trim().toLowerCase())
  const stillGood = existing && !existing.accepted_at && !existing.revoked_at && Date.parse(existing.expires_at) > Date.now()
  if (stillGood) return
  const { role } = await liveActor(db, { sub: opts.invitedBy.id, company_id: opts.companyId })
  await inviteToTeam(db, { ...opts, invitedBy: { ...opts.invitedBy, role } })
}
