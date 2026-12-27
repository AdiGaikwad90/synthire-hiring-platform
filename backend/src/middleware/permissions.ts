import { ROLES, type Role } from '../types/auth'

/** How far a role's hold on a permission reaches. */
export type Scope = 'company' | 'interview' | 'self'

/** Each permission, and the scope every role that holds it has. A role not listed does not hold it. */
export const GRANTS = {
  'team.read': { admin: 'company', recruiter: 'company' },
  'team.invite_interviewer': { admin: 'company', recruiter: 'company' },
  'team.manage': { admin: 'company' },
  'audit.read': { admin: 'company' },
  'settings.rounds': { admin: 'company', recruiter: 'company' },
  'email.activity': { admin: 'company', recruiter: 'company' },
  'analytics.read': { admin: 'company', recruiter: 'company' },
  'jobs.read': { admin: 'company', recruiter: 'company', interviewer: 'interview' },
  'jobs.write': { admin: 'company', recruiter: 'company' },
  'candidates.read': { admin: 'company', recruiter: 'company', interviewer: 'interview' },
  'candidates.write': { admin: 'company', recruiter: 'company' },
  'candidates.move': { admin: 'company', recruiter: 'company' },
  'questions.generate': { admin: 'company', recruiter: 'company', interviewer: 'interview' },
  'interviews.read': { admin: 'company', recruiter: 'company', interviewer: 'interview' },
  'interviews.schedule': { admin: 'company', recruiter: 'company' },
  'feedback.write': { admin: 'company', recruiter: 'company', interviewer: 'interview' },
  'account.self': { admin: 'self', recruiter: 'self', interviewer: 'self' },
} as const satisfies Record<string, Partial<Record<Role, Scope>>>

export type Permission = keyof typeof GRANTS

/** The permission a caller needs to send, send again or withdraw an invitation for a role (P3). */
export const INVITE_NEEDS: Record<Role, Permission> = {
  interviewer: 'team.invite_interviewer',
  recruiter: 'team.manage',
  admin: 'team.manage',
}

/** The permission an invitation for this stored value needs. A value that is not a role needs `team.manage` (fail closed). */
export const inviteNeeds = (role: unknown): Permission => (isRole(role) ? INVITE_NEEDS[role] : 'team.manage')

export const PERMISSIONS = Object.keys(GRANTS) as readonly Permission[]

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
}

/** The scope a role holds a permission in. Null for a role without it, for anything that is not a role, and for a name not in the map. */
export function scopeOf(role: unknown, permission: Permission): Scope | null {
  if (!isRole(role) || !Object.hasOwn(GRANTS, permission)) return null
  const grant: Partial<Record<Role, Scope>> = GRANTS[permission]
  return Object.hasOwn(grant, role) ? (grant as Record<Role, Scope>)[role] : null
}

/** Every permission a role holds, with its scope. `{}` for anything that is not a role. */
export function permissionsOf(role: unknown): Partial<Record<Permission, Scope>> {
  const held: Partial<Record<Permission, Scope>> = {}
  for (const p of PERMISSIONS) {
    const scope = scopeOf(role, p)
    if (scope) held[p] = scope
  }
  return held
}

/** The roles that hold a permission, in any scope: for a statement that must check a role in SQL, bound as values. */
export function rolesWith(permission: Permission): Role[] {
  return ROLES.filter((r) => scopeOf(r, permission) !== null)
}
