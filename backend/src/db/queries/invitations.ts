import { nanoid } from 'nanoid'
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import type { AuditAction, When } from './audit'

export interface InvitationRow {
  id: string
  company_id: string
  email: string
  role: string
  token_hash: string
  invited_by: string | null
  created_at: string
  expires_at: string
  accepted_at: string | null
  revoked_at: string | null
}

/** What the team page lists: never the token hash. */
export function toPublicInvitation(row: InvitationRow & { invited_by_name?: string | null }) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    created_at: row.created_at,
    expires_at: row.expires_at,
    expired: Date.parse(row.expires_at) <= Date.now(),
    invited_by_name: row.invited_by_name ?? null,
    invited_by_id: row.invited_by,
  }
}

export const placeholders = (values: readonly unknown[]) => values.map(() => '?').join(',')

/** Not accepted and not revoked. An expired one is still listed, marked `expired`, so it can be sent again. */
export const PENDING = 'accepted_at IS NULL AND revoked_at IS NULL'

export async function countPendingInvitations(db: D1Database, companyId: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM invitations WHERE company_id = ? AND ${PENDING}`).bind(companyId).first<{ n: number }>()
  return row?.n ?? 0
}

export async function findInvitation(db: D1Database, companyId: string, email: string): Promise<InvitationRow | null> {
  return db.prepare('SELECT * FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, email).first<InvitationRow>()
}

/** The condition "this user's row is still active, of this company and of one of these roles" (P2), for a statement of a batch. */
export const callerHolds = (userId: string, companyId: string, roles: readonly string[]): When =>
  ({ sql: `EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.company_id = ? AND u.status = 'active' AND u.role IN (${placeholders(roles)}))`, binds: [userId, companyId, ...roles] })

/**
 * Creates the invitation for (company, address), or replaces the one there:
 * new token, new expiry, pending again. The old link stops working because its
 * hash is gone. As a statement, for a batch; it answers the row (RETURNING *).
 * `handle`: the roles the inviter may replace (P3, null = all): a PENDING invitation of any other role is left
 * as it is and the statement answers no row, so the check and the write cannot come apart.
 * `id` is the id of a new row: a replaced row keeps its own.
 * `inviter_roles`: the roles an inviter may hold to send this invitation (P2). The statement writes only while
 * the inviter's row is still of the company, active and of one of them, so a demotion that lands first stops it.
 */
export function upsertInvitationStatement(
  db: D1Database,
  data: { id: string; company_id: string; email: string; role: string; token_hash: string; invited_by: string; expires_at: string; inviter_roles: readonly string[] },
  handle: readonly string[] | null = null,
): D1PreparedStatement {
  const holds = callerHolds(data.invited_by, data.company_id, data.inviter_roles)
  return db
    .prepare(
      `INSERT INTO invitations (id, company_id, email, role, token_hash, invited_by, created_at, expires_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${holds.sql}
       ON CONFLICT (company_id, email) DO UPDATE SET
         role = excluded.role, token_hash = excluded.token_hash, invited_by = excluded.invited_by,
         created_at = excluded.created_at, expires_at = excluded.expires_at, accepted_at = NULL, revoked_at = NULL
       ${handle ? `WHERE invitations.accepted_at IS NOT NULL OR invitations.revoked_at IS NOT NULL OR invitations.role IN (${placeholders(handle)})` : ''}
       RETURNING *`,
    )
    .bind(data.id, data.company_id, data.email, data.role, data.token_hash, data.invited_by, new Date().toISOString(), data.expires_at, ...holds.binds, ...(handle ?? []))
}

/**
 * The `invitation_sent` audit row (SYN-172), for the upsert's batch, after it. Its target is the
 * invitation of (company, address) as the upsert left it, so two first invitations of one address at
 * once both name the one row that exists. Only while the row still holds `token_hash` (this
 * upsert wrote it: when P3 left the row alone there is nothing to record). The address and the role only — never the token or its hash.
 */
export function invitationSentStatement(
  db: D1Database,
  e: { company_id: string; email: string; role: string; actor_id: string; token_hash: string },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO audit_log (id, company_id, actor_id, action, target_type, target_id, detail, created_at)
       SELECT ?, company_id, ?, ?, 'invitation', id, ?, ? FROM invitations WHERE company_id = ? AND email = ? AND token_hash = ?`,
    )
    .bind(nanoid(), e.actor_id, 'invitation_sent' satisfies AuditAction, JSON.stringify({ email: e.email, role: e.role }), new Date().toISOString(), e.company_id, e.email, e.token_hash)
}

export async function listPendingInvitations(db: D1Database, companyId: string) {
  const { results } = await db
    .prepare(
      `SELECT i.*, u.name AS invited_by_name
         FROM invitations i LEFT JOIN users u ON u.id = i.invited_by AND u.company_id = i.company_id
        WHERE i.company_id = ? AND i.accepted_at IS NULL AND i.revoked_at IS NULL
        ORDER BY i.created_at DESC, i.id`,
    )
    .bind(companyId)
    .all<InvitationRow & { invited_by_name: string | null }>()
  return results.map(toPublicInvitation)
}

/** A pending invitation of this company, or null. */
export async function findPendingInvitation(db: D1Database, id: string, companyId: string): Promise<InvitationRow | null> {
  return db.prepare(`SELECT * FROM invitations WHERE id = ? AND company_id = ? AND ${PENDING}`).bind(id, companyId).first<InvitationRow>()
}

/** `handle`: the roles the caller may handle (P3), so a role that changed after the read stops the statement. Null: all. */
const roleIn = (handle: readonly string[] | null) => (handle ? ` AND role IN (${placeholders(handle)})` : '')

/** The condition "this invitation of this company is still pending", for a statement of a batch. */
export const stillPending = (id: string, companyId: string, handle: readonly string[] | null = null, caller?: When): When =>
  ({ sql: `EXISTS (SELECT 1 FROM invitations WHERE id = ? AND company_id = ? AND ${PENDING}${roleIn(handle)})${caller ? ` AND ${caller.sql}` : ''}`, binds: [id, companyId, ...(handle ?? []), ...(caller?.binds ?? [])] })

/** Revokes a pending invitation of this company, as a statement; it changes no row when there is none. `caller`: also only while it holds. */
export function revokeInvitationStatement(db: D1Database, id: string, companyId: string, now: string, handle: readonly string[] | null = null, caller?: When): D1PreparedStatement {
  return db.prepare(`UPDATE invitations SET revoked_at = ? WHERE id = ? AND company_id = ? AND ${PENDING}${roleIn(handle)}${caller ? ` AND ${caller.sql}` : ''}`).bind(now, id, companyId, ...(handle ?? []), ...(caller?.binds ?? []))
}

export async function findInvitationByTokenHash(db: D1Database, tokenHash: string) {
  return db
    .prepare(
      `SELECT i.*, c.name AS company_name, u.name AS invited_by_name
         FROM invitations i JOIN companies c ON c.id = i.company_id
         LEFT JOIN users u ON u.id = i.invited_by AND u.company_id = i.company_id
        WHERE i.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<InvitationRow & { company_name: string; invited_by_name: string | null }>()
}

/** Why an invitation cannot be used, or null when it can. */
export function invitationProblem(row: Pick<InvitationRow, 'accepted_at' | 'revoked_at' | 'expires_at'>): string | null {
  if (row.accepted_at) return 'This invitation has already been used. Sign in instead.'
  if (row.revoked_at) return 'This invitation was withdrawn. Ask for a new one.'
  if (Date.parse(row.expires_at) <= Date.now()) return 'This invitation has expired. Ask for a new one.'
  return null
}
