import type { MiddlewareHandler } from 'hono'
import { AppError } from '../types/api'
import type { JWTPayload } from '../types/auth'
import { ROLES, type Role } from '../types/auth'
import { INVITE_NEEDS, isRole, scopeOf, type Permission } from './permissions'

/**
 * Access guards (SYN-166).
 *
 * The rule lives in ONE place: the permission map (`permissions.ts`) says which
 * role holds which permission, and in which scope — `company` (all of the
 * company's records), `interview` (only what belongs to an interview assigned
 * to the caller) or `self` (the caller's own account). Every guard here asks the
 * map; no route or service compares a role name
 * (`tests/unit/middleware/no-role-names.test.ts` fails if one does).
 *
 * A `self` grant narrows nothing here: `requirePermission` passes it as it is,
 * so the handler of such a route must key on `user.sub`.
 *
 * Every guard is fail-closed: a permission the role does not hold, and any value
 * that is not a role, is refused with 403.
 *
 * - `permit(p)` — route middleware, for a route where the interview scope is not
 *   enough. FIRST on the route, before any validator.
 * - `requireOwnInterview(user, p, interviewerId)` — an interview: the company
 *   scope passes, the interview scope passes for the caller's own interview.
 * - `requireInterviewAccess(user, p, isAssigned)` — the candidate or job of an
 *   interview: the company scope passes, the interview scope passes when the
 *   caller has an interview for the record.
 * - `can` / `hasCompanyScope` — for a route that answers every holder but
 *   shows the company scope more (the interview list, a file name, a count).
 */

type Who = { role: unknown }

export { isRole } from './permissions'

/** True when the role holds the permission, in any scope. */
export function can(who: Who, permission: Permission): boolean {
  return scopeOf(who.role, permission) !== null
}

/** True when the caller may send, send again or withdraw an invitation for this role. A value that is not a role needs `team.manage` (fail closed). */
export function canInvite(who: Who, invitedRole: unknown): boolean {
  return can(who, isRole(invitedRole) ? INVITE_NEEDS[invitedRole] : 'team.manage')
}

/**
 * The roles this caller may send, send again or withdraw an invitation for, bound as values in the
 * statements that must not write for anyone else (P3). Null when it is every role: no clause then.
 * A stored value that is not a role is in no list, so the SQL refuses it as `canInvite` does.
 */
export function invitableRoles(who: Who): Role[] | null {
  const roles = ROLES.filter((r) => canInvite(who, r))
  return roles.length === ROLES.length ? null : roles
}

/** True when the role holds the permission for the whole company. */
export function hasCompanyScope(who: Who, permission: Permission): boolean {
  return scopeOf(who.role, permission) === 'company'
}

/** 403 unless the scope is `company` or `self`. The interview scope is not enough here. */
export function requirePermission(who: Who, permission: Permission): void {
  const scope = scopeOf(who.role, permission)
  if (scope === 'company' || scope === 'self') return
  throw new AppError('Forbidden: insufficient permissions', 403)
}

/**
 * Route form of requirePermission. Put it FIRST on a route, before any
 * validator: a refused caller never gets a 422 that reveals the request schema,
 * and nothing — body parsing, uploads, writes — runs for them. On a whole
 * router, `router.use('*', permit(p))` goes AFTER authMiddleware.
 */
export const permit = (permission: Permission): MiddlewareHandler => async (c, next) => {
  requirePermission(c.get('user'), permission)
  await next()
}

/** Company scope passes; interview scope passes for the caller's own interview. */
export function requireOwnInterview(user: JWTPayload, permission: Permission, interviewerId: string | null): void {
  const scope = scopeOf(user.role, permission)
  if (scope === 'company') return
  if (scope === 'interview' && interviewerId !== null && interviewerId === user.sub) return
  throw new AppError('Forbidden: you can only access your own interviews', 403)
}

/**
 * Company scope passes without the lookup; interview scope passes when
 * isAssigned() does. Call it AFTER the company-scoped fetch, so another
 * company's id stays a 404 and only "exists, but not yours" is a 403.
 */
export async function requireInterviewAccess(
  user: JWTPayload,
  permission: Permission,
  isAssigned: () => Promise<boolean>,
): Promise<void> {
  const scope = scopeOf(user.role, permission)
  if (scope === 'company') return
  if (scope === 'interview' && (await isAssigned())) return
  throw new AppError('Forbidden: you can only access candidates and jobs from your own interviews', 403)
}
