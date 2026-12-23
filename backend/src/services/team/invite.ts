import type { D1Database } from '@cloudflare/workers-types'
import { nanoid } from 'nanoid'
import { AppError } from '../../types/api'
import { generateRefreshToken, hashToken } from '../../middleware/auth'
import { queueEmail } from '../../db/queries/email'
import { findUserByEmail } from '../../db/queries/users'
import { auditEvent } from '../../db/queries/audit'
import { countPendingInvitations, findInvitation, upsertInvitationStatement, type InvitationRow } from '../../db/queries/invitations'

/** How long an invitation link works. */
export const INVITE_EXPIRY_DAYS = 7
/** Pending invitations a company can hold — keeps the invite form from being an email cannon. */
export const MAX_PENDING_INVITATIONS = 25

export interface InviteOptions {
  companyId: string
  companyName: string
  email: string
  invitedBy: { id: string; name: string }
  frontendUrl: string
  /** The interview this person is being asked to run, when the invitation comes from scheduling one. */
  interview?: { candidateName: string; jobTitle: string; scheduledAt: string; timeZone?: string | null; durationMinutes: number; /** What the recruiter wrote for the interviewer (SYN-071). */ notes?: string }
}

/** Why an address cannot be invited: who already holds it. */
export type InviteConflict = 'on_team' | 'other_company'

/** Who already holds an address, or null when it is free to invite. */
export async function inviteConflict(db: D1Database, companyId: string, email: string): Promise<InviteConflict | null> {
  const user = await findUserByEmail(db, email)
  if (!user) return null
  return user.company_id === companyId ? 'on_team' : 'other_company'
}

/**
 * Invites an address into a company as an interviewer: creates (or replaces)
 * the invitation and queues the email with the one-time link. The token exists
 * in that link only; the database keeps its hash. Throws 409 when the address
 * already has an account, or when the company is at its pending limit (SYN-003).
 */
export async function inviteToTeam(
  db: D1Database,
  opts: InviteOptions,
): Promise<InvitationRow> {
  const email = opts.email.trim().toLowerCase()

  const conflict = await inviteConflict(db, opts.companyId, email)
  if (conflict === 'on_team') throw new AppError(`${email} is already on your team.`, 409)
  if (conflict === 'other_company') throw new AppError(`${email} already has a Synthire account with another company.`, 409)

  // A new address needs a free slot; sending again to one already invited does not.
  const existing = await findInvitation(db, opts.companyId, email)
  const isPending = existing && !existing.accepted_at && !existing.revoked_at
  if (!isPending && (await countPendingInvitations(db, opts.companyId)) >= MAX_PENDING_INVITATIONS) {
    throw new AppError(`Your team has ${MAX_PENDING_INVITATIONS} pending invitations. Withdraw some before inviting more.`, 409)
  }

  const token = generateRefreshToken()
  const role = 'interviewer'
  // Sent again, it is the same invitation: its id, so both rows are about one target. Two first
  // invitations of one address at the same moment can leave the later row about an id the upsert
  // did not keep (it keeps the row already there) — accepted: the window is one round trip.
  const id = existing?.id ?? nanoid()
  // The invitation and its audit row (SYN-172) commit together.
  const [upserted] = await db.batch([
    upsertInvitationStatement(db, {
      id,
      company_id: opts.companyId,
      email,
      role,
      token_hash: await hashToken(token),
      invited_by: opts.invitedBy.id,
      expires_at: new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 3600 * 1000).toISOString(),
    }),
    auditEvent(db, {
      companyId: opts.companyId, actorId: opts.invitedBy.id, action: 'invitation_sent', target: { type: 'invitation', id }, detail: { email, role },
    }),
  ])
  const invitation = upserted.results[0] as InvitationRow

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
 * Anyone else is invited (throws like inviteToTeam when that is not possible).
 */
export async function ensureInvited(db: D1Database, opts: InviteOptions): Promise<void> {
  const existing = await findInvitation(db, opts.companyId, opts.email.trim().toLowerCase())
  const stillGood = existing && !existing.accepted_at && !existing.revoked_at && Date.parse(existing.expires_at) > Date.now()
  if (!stillGood) await inviteToTeam(db, opts)
}
