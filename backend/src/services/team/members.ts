import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { ROLES, ROLE_NAME, type JWTPayload, type Role } from '../../types/auth'
import type { UserRow } from '../../types/db'
import type { TeamChangeTemplateData } from '../../types/email'
import { AppError } from '../../types/api'
import { can } from '../../middleware/authorize'
import { INVITE_NEEDS, isRole, rolesWith } from '../../middleware/permissions'
import { auditEvent, type When } from '../../db/queries/audit'
import { queueEmailWhenStatement } from '../../db/queries/email'
import { findMember } from '../../db/queries/team'

/**
 * The caller's row, read on this request (P1). A route that decides from it
 * acts on the stored role and status, not on the token: a token stays valid for
 * up to 15 minutes after its user is removed or demoted.
 * 401 "Your session has ended. Sign in again." when the row is gone, removed,
 * or of another company than the token's.
 */
export async function liveActor(db: D1Database, user: JWTPayload): Promise<UserRow> {
  const row = await db
    .prepare("SELECT * FROM users WHERE id = ? AND company_id = ? AND status = 'active'")
    .bind(user.sub, user.company_id)
    .first<UserRow>()
  if (!row) throw new AppError('Your session has ended. Sign in again.', 401)
  return row
}

const placeholders = (values: readonly unknown[]) => values.map(() => '?').join(', ')

/** The `team_change` email to a member, queued only while `when` holds (P10). Put it before the change. */
export function teamChangeEmail(
  db: D1Database,
  e: { companyId: string; to: string; data: TeamChangeTemplateData },
  when: When,
): D1PreparedStatement {
  return queueEmailWhenStatement(db, { companyId: e.companyId, recipientEmail: e.to, emailType: 'team_change', templateData: { ...e.data } }, when)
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
  const mine = `invited_by = ? AND company_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND role IN (${placeholders(STRONG)})`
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

/**
 * An admin changes a member's role. One batch, every statement under the same condition: the target is
 * active, still has the role that was read, is not the caller; the caller is still an active holder of
 * `team.manage`. So a company cannot lose its last admin, and a check and its write cannot come apart.
 */
export async function changeRole(db: D1Database, actor: UserRow, targetId: string, role: Role) {
  const target = await findMember(db, targetId, actor.company_id)
  if (!target) throw new AppError('Member not found', 404)
  if (target.id === actor.id) throw new AppError('You cannot change your own role. Ask another admin.', 409)
  if (target.status !== 'active') throw new AppError('This person was removed from the team. Bring them back first.', 409)
  const from = target.role
  const member = { id: target.id, name: target.name, email: target.email, role, status: target.status }
  if (from === role) return member

  const holders = rolesWith('team.manage')
  const when: When = {
    sql: `EXISTS (SELECT 1 FROM users t WHERE t.id = ? AND t.company_id = ? AND t.status = 'active' AND t.role = ? AND t.id <> ?
            AND EXISTS (SELECT 1 FROM users a WHERE a.id = ? AND a.company_id = ? AND a.role IN (${placeholders(holders)}) AND a.status = 'active'))`,
    binds: [target.id, actor.company_id, from, actor.id, actor.id, actor.company_id, ...holders],
  }
  const company = await db.prepare('SELECT name FROM companies WHERE id = ?').bind(actor.company_id).first<{ name: string }>()
  const now = new Date().toISOString()
  const withdraw = can({ role: from }, 'team.manage') && !can({ role }, 'team.manage')
  const results = await db.batch([
    auditEvent(db, { companyId: actor.company_id, actorId: actor.id, action: 'role_changed', target: { type: 'user', id: target.id }, detail: { from, to: role } }, when),
    teamChangeEmail(db, {
      companyId: actor.company_id, to: target.email,
      data: { change: 'role_changed', name: target.name, companyName: company?.name ?? 'Synthire', actorName: actor.name, fromRole: word(from), toRole: word(role) },
    }, when),
    ...(withdraw ? withdrawStrongInvitationsOf(db, { companyId: actor.company_id, userId: target.id, actorId: actor.id, now }, when) : []),
    db.prepare(
      `UPDATE users SET role = ? WHERE id = ? AND company_id = ? AND status = 'active' AND role = ? AND id <> ?
         AND EXISTS (SELECT 1 FROM users a WHERE a.id = ? AND a.company_id = ? AND a.role IN (${placeholders(holders)}) AND a.status = 'active')`,
    ).bind(role, target.id, actor.company_id, from, actor.id, actor.id, actor.company_id, ...holders),
  ])
  if ((results[results.length - 1].meta?.changes ?? 0) === 0) throw new AppError(CONFLICT, 409)
  return member
}
