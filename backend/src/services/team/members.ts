import type { D1Database } from '@cloudflare/workers-types'
import type { JWTPayload } from '../../types/auth'
import type { UserRow } from '../../types/db'
import { AppError } from '../../types/api'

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
