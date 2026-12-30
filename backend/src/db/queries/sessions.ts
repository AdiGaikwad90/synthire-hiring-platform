import type { When } from './audit'

/** Revokes every refresh token of a user and clears `replaced_by`, so no old token stays a reuse trigger. */
export const DISARM_ALL = 'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?), replaced_by = NULL WHERE user_id = ? AND (revoked_at IS NULL OR replaced_by IS NOT NULL)'

/** `DISARM_ALL` as a statement. With `when`, it changes rows only while that condition holds (put it in a batch). */
export function disarmAll(db: D1Database, userId: string, nowSeconds: number, when?: When): D1PreparedStatement {
  return db
    .prepare(when ? `${DISARM_ALL} AND ${when.sql}` : DISARM_ALL)
    .bind(nowSeconds, userId, ...(when?.binds ?? []))
}
