import type { D1Database } from '@cloudflare/workers-types'
import type { UserRow } from '../../types/db'

/** Everyone of the company, active members first and removed ones after, with the interviews each is still to run. Never the password hash. */
export async function listMembers(db: D1Database, companyId: string) {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, u.status, u.created_at, u.removed_at,
              (SELECT COUNT(*) FROM interviews i
                WHERE i.interviewer_id = u.id AND i.company_id = u.company_id AND i.status = 'scheduled') AS scheduled_interviews
         FROM users u WHERE u.company_id = ?
        ORDER BY u.status = 'removed', u.created_at, u.id`,
    )
    .bind(companyId)
    .all<{ id: string; name: string; email: string; role: string; status: string; created_at: string; removed_at: string | null; scheduled_interviews: number }>()
  return results
}

/** The company's name, for an email; 'Synthire' when there is no row. */
export async function companyName(db: D1Database, id: string): Promise<string> {
  return (await db.prepare('SELECT name FROM companies WHERE id = ?').bind(id).first<{ name: string }>())?.name ?? 'Synthire'
}

/** A user of this company, of any status, or null. */
export async function findMember(db: D1Database, id: string, companyId: string): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE id = ? AND company_id = ?').bind(id, companyId).first<UserRow>()
}
