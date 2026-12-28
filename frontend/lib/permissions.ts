import type { Role } from './roles'

/**
 * What the signed-in user may do. The API sends the map with the user (`permissions`, from
 * backend/src/middleware/permissions.ts); a screen asks it here instead of comparing the
 * role name. The list of names is written out because the frontend does not import from
 * the backend — tests/permissions.test.ts fails when the two lists differ.
 */
export const PERMISSIONS = [
  'team.read',
  'team.invite_interviewer',
  'team.manage',
  'audit.read',
  'settings.rounds',
  'email.activity',
  'analytics.read',
  'jobs.read',
  'jobs.write',
  'candidates.read',
  'candidates.write',
  'candidates.move',
  'questions.generate',
  'interviews.read',
  'interviews.schedule',
  'feedback.write',
  'account.self',
] as const

export type Permission = (typeof PERMISSIONS)[number]

/** The permission a user needs to send, send again or withdraw an invitation for a role — the API's `INVITE_NEEDS`; a test compares the two. */
export const INVITE_NEEDS: Record<Role, Permission> = {
  interviewer: 'team.invite_interviewer',
  recruiter: 'team.manage',
  admin: 'team.manage',
}

/**
 * `permissions` is optional on purpose: a browser can hold a user saved before the
 * API sent it (the cached user shows until /api/auth/me answers, and stays if that fails).
 * Such a user holds nothing, so a screen shows no action rather than crashing.
 */
type Holder = { permissions?: Record<string, string> | null } | null | undefined

const scopeOf = (user: Holder, permission: Permission): string | null => {
  const held = user?.permissions
  const scope = held && Object.hasOwn(held, permission) ? held[permission] : null
  return typeof scope === 'string' && scope !== '' ? scope : null
}

/** The user holds the permission, in any scope. */
export const can = (user: Holder, permission: Permission): boolean => scopeOf(user, permission) !== null

/** The user holds the permission for the whole company (not only their own interviews or themselves). */
export const hasCompanyScope = (user: Holder, permission: Permission): boolean =>
  scopeOf(user, permission) === 'company'
