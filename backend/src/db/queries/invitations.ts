import { nanoid } from 'nanoid'
import type { D1Database } from '@cloudflare/workers-types'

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
  }
}

/** Not accepted and not revoked. An expired one is still listed, marked `expired`, so it can be sent again. */
const PENDING = 'accepted_at IS NULL AND revoked_at IS NULL'

export async function countPendingInvitations(db: D1Database, companyId: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM invitations WHERE company_id = ? AND ${PENDING}`).bind(companyId).first<{ n: number }>()
  return row?.n ?? 0
}

export async function findInvitation(db: D1Database, companyId: string, email: string): Promise<InvitationRow | null> {
  return db.prepare('SELECT * FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, email).first<InvitationRow>()
}

/**
 * Creates the invitation for (company, address), or replaces the one there:
 * new token, new expiry, pending again. The old link stops working because its
 * hash is gone.
 */
export async function upsertInvitation(
  db: D1Database,
  data: { company_id: string; email: string; role: string; token_hash: string; invited_by: string; expires_at: string },
): Promise<InvitationRow> {
  const now = new Date().toISOString()
  const row = await db
    .prepare(
      `INSERT INTO invitations (id, company_id, email, role, token_hash, invited_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (company_id, email) DO UPDATE SET
         role = excluded.role, token_hash = excluded.token_hash, invited_by = excluded.invited_by,
         created_at = excluded.created_at, expires_at = excluded.expires_at, accepted_at = NULL, revoked_at = NULL
       RETURNING *`,
    )
    .bind(nanoid(), data.company_id, data.email, data.role, data.token_hash, data.invited_by, now, data.expires_at)
    .first<InvitationRow>()
  return row as InvitationRow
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

/** True when a pending invitation of this company was revoked. */
export async function revokeInvitation(db: D1Database, id: string, companyId: string): Promise<boolean> {
  const result = await db
    .prepare(`UPDATE invitations SET revoked_at = ? WHERE id = ? AND company_id = ? AND ${PENDING}`)
    .bind(new Date().toISOString(), id, companyId)
    .run()
  return (result.meta?.changes ?? 0) > 0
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
