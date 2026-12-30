import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { ROLES, ROLE_NAME, type JWTPayload, type Role } from '../../types/auth'
import type { UserRow } from '../../types/db'
import type { TeamChangeTemplateData } from '../../types/email'
import { AppError } from '../../types/api'
import { can } from '../../middleware/authorize'
import { INVITE_NEEDS, isRole, rolesWith } from '../../middleware/permissions'
import { PENDING, callerHolds, placeholders } from '../../db/queries/invitations'
import { auditEvent, type When } from '../../db/queries/audit'
import { CANDIDATES_EMAIL, queueEmailStatement } from '../../db/queries/email'
import { findMember } from '../../db/queries/team'
import { disarmAll } from '../../db/queries/sessions'

/**
 * The caller's row, read on this request (P1). A route that decides from it
 * acts on the stored role and status, not on the token: a token stays valid for
 * up to 15 minutes after its user is removed or demoted.
 * 401 "Your session has ended. Sign in again." when the row is gone, removed,
 * or of another company than the token's.
 */
export async function liveActor(db: D1Database, user: Pick<JWTPayload, 'sub' | 'company_id'>): Promise<UserRow> {
  const row = await db
    .prepare("SELECT * FROM users WHERE id = ? AND company_id = ? AND status = 'active'")
    .bind(user.sub, user.company_id)
    .first<UserRow>()
  if (!row) throw new AppError('Your session has ended. Sign in again.', 401)
  return row
}

/** The `team_change` email to a member, queued only while `when` holds (P10). Put it before the change. */
export function teamChangeEmail(
  db: D1Database,
  e: { companyId: string; to: string; data: TeamChangeTemplateData },
  when: When,
): D1PreparedStatement {
  return queueEmailStatement(db, { companyId: e.companyId, recipientEmail: e.to, emailType: 'team_change', templateData: { ...e.data } }, when)
}

/** The roles an invitation needs `team.manage` to send: the ones a member who loses `team.manage` may no longer have invited (P2). */
const STRONG = ROLES.filter((r) => INVITE_NEEDS[r] === 'team.manage')

/**
 * Statements that withdraw the pending strong invitations a user sent (P2): an `invitation_withdrawn`
 * audit row for each, the unsent emails of them, then the revoke. Each holds only while `when` does.
 * The order matters: the first two find the invitations by "still pending", which the last one ends.
 */
export function withdrawStrongInvitationsOf(
  db: D1Database,
  e: { companyId: string; userId: string; actorId: string; now: string },
  when: When,
): D1PreparedStatement[] {
  const mine = `invited_by = ? AND company_id = ? AND ${PENDING} AND role IN (${placeholders(STRONG)})`
  const mineBinds = [e.userId, e.companyId, ...STRONG]
  return [
    db.prepare(
      `INSERT INTO audit_log (id, company_id, actor_id, action, target_type, target_id, detail, created_at)
       SELECT lower(hex(randomblob(16))), company_id, ?, 'invitation_withdrawn', 'invitation', id, json_object('email', email), ?
         FROM invitations WHERE ${mine} AND ${when.sql}`,
    ).bind(e.actorId, e.now, ...mineBinds, ...when.binds),
    db.prepare(
      `DELETE FROM email_queue
        WHERE status = 'pending' AND email_type = 'team_invite' AND company_id = ?
          AND CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.invitationId') END IN (SELECT id FROM invitations WHERE ${mine})
          AND ${when.sql}`,
    ).bind(e.companyId, ...mineBinds, ...when.binds),
    db.prepare(`UPDATE invitations SET revoked_at = ? WHERE ${mine} AND ${when.sql}`).bind(e.now, ...mineBinds, ...when.binds),
  ]
}

const CONFLICT = 'This member was changed by someone else. Reload the page and try again.'
const word = (role: string) => (isRole(role) ? ROLE_NAME[role] : role)
const companyName = async (db: D1Database, id: string) =>
  (await db.prepare('SELECT name FROM companies WHERE id = ?').bind(id).first<{ name: string }>())?.name ?? 'Synthire'

/**
 * The condition of every statement of a change of a member: the target is still `status`, in the company, of the role and
 * the address that were read, and is not the caller; the caller is still an active holder of `team.manage`.
 * `status` is `active`, or `removed` for a restore.
 * The address, because statements find the member's emails by it and send the notice to it. So a company cannot lose
 * its last admin, a check and its write cannot come apart, and of two changes of one member at the same moment only
 * the first is written.
 */
function memberUnchanged(actor: UserRow, target: UserRow, status: 'active' | 'removed' = 'active'): When {
  const holds = callerHolds(actor.id, actor.company_id, rolesWith('team.manage'))
  return {
    sql: `EXISTS (SELECT 1 FROM users t WHERE t.id = ? AND t.company_id = ? AND t.status = ? AND t.role = ? AND t.email = ? AND t.id <> ? AND ${holds.sql})`,
    binds: [target.id, actor.company_id, status, target.role, target.email, actor.id, ...holds.binds],
  }
}

/** An admin changes a member's role: one batch, every statement under `memberUnchanged()`, the `UPDATE` last. */
export async function changeRole(db: D1Database, actor: UserRow, targetId: string, role: Role) {
  const target = await findMember(db, targetId, actor.company_id)
  if (!target) throw new AppError('Member not found', 404)
  if (target.id === actor.id) throw new AppError('You cannot change your own role. Ask another admin.', 409)
  if (target.status !== 'active') throw new AppError('This person was removed from the team. Bring them back first.', 409)
  const from = target.role
  const member = { id: target.id, name: target.name, email: target.email, role, status: target.status }
  if (from === role) return member

  const when = memberUnchanged(actor, target)
  const company = await companyName(db, actor.company_id)
  const now = new Date().toISOString()
  const withdraw = can({ role: from }, 'team.manage') && !can({ role }, 'team.manage')
  const results = await db.batch([
    auditEvent(db, { companyId: actor.company_id, actorId: actor.id, action: 'role_changed', target: { type: 'user', id: target.id }, detail: { from, to: role } }, when),
    teamChangeEmail(db, {
      companyId: actor.company_id, to: target.email,
      data: { change: 'role_changed', name: target.name, companyName: company, actorName: actor.name, fromRole: word(from), toRole: word(role) },
    }, when),
    ...(withdraw ? withdrawStrongInvitationsOf(db, { companyId: actor.company_id, userId: target.id, actorId: actor.id, now }, when) : []),
    db.prepare(`UPDATE users SET role = ? WHERE id = ? AND ${when.sql}`).bind(role, target.id, ...when.binds),
  ])
  if ((results[results.length - 1].meta?.changes ?? 0) === 0) throw new AppError(CONFLICT, 409)
  return member
}

/**
 * Statements that delete a member's reset and address-change links and their unsent emails. A removal ends them,
 * and a restore ends the ones that a request of before the removal wrote just after it: dead while the member is
 * removed, they would work again once the member is back.
 */
function dropLinks(db: D1Database, target: UserRow, when: When): D1PreparedStatement[] {
  return [
    db.prepare(`DELETE FROM password_resets WHERE user_id = ? AND ${when.sql}`).bind(target.id, ...when.binds),
    db.prepare(`DELETE FROM email_queue WHERE status = 'pending' AND email_type = 'password_reset' AND recipient_email = ? AND ${when.sql}`)
      .bind(target.email, ...when.binds),
    db.prepare(`DELETE FROM email_changes WHERE user_id = ? AND ${when.sql}`).bind(target.id, ...when.binds),
    db.prepare(
      `DELETE FROM email_queue WHERE status = 'pending' AND email_type = 'email_change'
          AND CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.userId') END = ? AND ${when.sql}`,
    ).bind(target.id, ...when.binds),
  ]
}

const REMOVED_INTERVIEWER = 'The interviewer was removed from the team — not sent'

/**
 * An admin removes a member (SYN-166): one batch, every statement under `memberUnchanged()`, the `UPDATE users`
 * last, because the statements before it find their rows by the state it changes. The member's access goes
 * with it: the pending strong invitations they sent (P2), the scheduled interviews they run and the unsent
 * emails to them for those (C13), a reset or address-change link they hold, and every session.
 */
export async function removeMember(db: D1Database, actor: UserRow, targetId: string) {
  const target = await findMember(db, targetId, actor.company_id)
  if (!target) throw new AppError('Member not found', 404)
  if (target.id === actor.id) throw new AppError('You cannot remove yourself. Ask another admin.', 409)
  if (target.status !== 'active') throw new AppError('This person is already removed.', 409)

  const when = memberUnchanged(actor, target)
  const co = actor.company_id
  const company = await companyName(db, co)
  const now = new Date()
  const withdraw = withdrawStrongInvitationsOf(db, { companyId: co, userId: target.id, actorId: actor.id, now: now.toISOString() }, when)
  const unassign = db.prepare(`UPDATE interviews SET interviewer_id = NULL WHERE company_id = ? AND interviewer_id = ? AND status = 'scheduled' AND ${when.sql}`)
    .bind(co, target.id, ...when.binds)
  const statements = [
    auditEvent(db, { companyId: co, actorId: actor.id, action: 'member_removed', target: { type: 'user', id: target.id } }, when),
    ...withdraw,
    // The member's own copy only, found by interviewer_id: before `unassign` clears it. The candidate's emails stay, also
    // when the member holds the address they go to. One sent to an address the member had before is stopped when it is due.
    // A row queued before migration 0015 has no company (a reminder waits until a day before its interview).
    db.prepare(
      `UPDATE email_queue SET status = 'skipped', last_error = ?
        WHERE status = 'pending' AND recipient_email = ? AND (company_id = ? OR company_id IS NULL) AND NOT ${CANDIDATES_EMAIL}
          AND CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.interviewId') END
              IN (SELECT id FROM interviews WHERE company_id = ? AND interviewer_id = ? AND status = 'scheduled')
          AND ${when.sql}`,
    ).bind(REMOVED_INTERVIEWER, target.email, co, co, target.id, ...when.binds),
    unassign,
    ...dropLinks(db, target, when),
    disarmAll(db, target.id, Math.floor(now.getTime() / 1000), when),
    teamChangeEmail(db, { companyId: co, to: target.email, data: { change: 'removed', name: target.name, companyName: company, actorName: actor.name } }, when),
    db.prepare(`UPDATE users SET status = 'removed', removed_at = ? WHERE id = ? AND ${when.sql}`).bind(now.toISOString(), target.id, ...when.binds),
  ]
  const results = await db.batch(statements)
  const changes = (s: D1PreparedStatement) => results[statements.indexOf(s)].meta?.changes ?? 0
  if (changes(statements[statements.length - 1]) === 0) throw new AppError(CONFLICT, 409)
  return { id: target.id, status: 'removed' as const, unassigned_interviews: changes(unassign), withdrawn_invitations: changes(withdraw[withdraw.length - 1]) }
}

/**
 * An admin brings a removed member back (SYN-166, P9): one batch under `memberUnchanged(…, 'removed')`, the `UPDATE`
 * last. Only `status` and `removed_at` change: the role, password, name and address stay, no session comes back,
 * and the interviews that were unassigned stay so. `loginUrl` is the sign-in address the email prints.
 */
export async function restoreMember(db: D1Database, actor: UserRow, targetId: string, loginUrl: string) {
  const target = await findMember(db, targetId, actor.company_id)
  if (!target) throw new AppError('Member not found', 404)
  if (target.status === 'active') throw new AppError('This person is on the team already.', 409)

  const when = memberUnchanged(actor, target, 'removed')
  const company = await companyName(db, actor.company_id)
  const results = await db.batch([
    auditEvent(db, { companyId: actor.company_id, actorId: actor.id, action: 'member_restored', target: { type: 'user', id: target.id } }, when),
    teamChangeEmail(db, {
      companyId: actor.company_id, to: target.email,
      data: { change: 'restored', name: target.name, companyName: company, actorName: actor.name, loginUrl },
    }, when),
    ...dropLinks(db, target, when),
    db.prepare(`UPDATE users SET status = 'active', removed_at = NULL WHERE id = ? AND ${when.sql}`).bind(target.id, ...when.binds),
  ])
  if ((results[results.length - 1].meta?.changes ?? 0) === 0) throw new AppError(CONFLICT, 409)
  return { id: target.id, status: 'active' as const, role: target.role }
}
