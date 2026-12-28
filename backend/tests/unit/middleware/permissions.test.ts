import { describe, it, expect } from 'vitest'
import { INVITE_NEEDS, PERMISSIONS, inviteNeeds, scopeOf, permissionsOf, rolesWith } from '../../../src/middleware/permissions'

/**
 * Tier A. The permission map is hand-written here a second time, so a wrong
 * edit to GRANTS fails the suite. Unknown roles get nothing (fail-closed).
 */

const ROLE_ORDER = ['admin', 'recruiter', 'interviewer'] as const

const EXPECTED: Record<string, [admin: string | null, recruiter: string | null, interviewer: string | null]> = {
  'team.read': ['company', 'company', null],
  'team.invite_interviewer': ['company', 'company', null],
  'team.manage': ['company', null, null],
  'audit.read': ['company', null, null],
  'settings.rounds': ['company', 'company', null],
  'email.activity': ['company', 'company', null],
  'analytics.read': ['company', 'company', null],
  'jobs.read': ['company', 'company', 'interview'],
  'jobs.write': ['company', 'company', null],
  'candidates.read': ['company', 'company', 'interview'],
  'candidates.write': ['company', 'company', null],
  'candidates.move': ['company', 'company', null],
  'questions.generate': ['company', 'company', 'interview'],
  'interviews.read': ['company', 'company', 'interview'],
  'interviews.schedule': ['company', 'company', null],
  'feedback.write': ['company', 'company', 'interview'],
  'account.self': ['self', 'self', 'self'],
}

describe('PERMISSIONS — happy path', () => {
  it('holds exactly the permissions of the table', () => {
    expect([...PERMISSIONS].sort()).toEqual(Object.keys(EXPECTED).sort())
  })
})

describe('scopeOf — happy path and variants', () => {
  it('gives each role the scope of the table, for every permission', () => {
    for (const p of PERMISSIONS)
      ROLE_ORDER.forEach((role, i) => expect(scopeOf(role, p), `${role} ${p}`).toBe(EXPECTED[p][i]))
  })
})

describe('scopeOf — invalid input', () => {
  it('gives nothing to what is not a role', () => {
    for (const role of ['guest', 'ADMIN', 'hiring_manager', '', null, undefined, 42, {}, ['admin'], '__proto__', 'constructor', 'toString'])
      for (const p of PERMISSIONS) expect(scopeOf(role, p), `${String(role)} ${p}`).toBeNull()
  })
})

describe('scopeOf — unknown permission name', () => {
  it('is null, not a throw, for a name the map does not have (a 403 upstream, not a 500)', () => {
    for (const name of ['invented.permission', '__proto__', 'constructor', 'toString'])
      expect(scopeOf('admin', name as never), name).toBeNull()
  })
})

describe('permissionsOf', () => {
  it("lists a role's permissions with their scopes", () => {
    expect(permissionsOf('interviewer')).toEqual({
      'jobs.read': 'interview',
      'candidates.read': 'interview',
      'questions.generate': 'interview',
      'interviews.read': 'interview',
      'feedback.write': 'interview',
      'account.self': 'self',
    })
  })

  it('gives {} for what is not a role', () => {
    for (const role of ['guest', '', null, undefined, 42, {}, ['admin'], '__proto__', 'constructor'])
      expect(permissionsOf(role), String(role)).toEqual({})
  })
})

describe('GRANTS — admin is never narrower than recruiter', () => {
  it('no permission is held by an admin less widely than by a recruiter', () => {
    for (const p of PERMISSIONS) {
      const recruiter = scopeOf('recruiter', p)
      if (recruiter !== null) expect(scopeOf('admin', p), p).toBe(recruiter)
    }
  })
})

// INVITE_NEEDS is a constant table: happy is the whole table; variants, boundaries, invalid input, empty and error are N/A (nothing computes or throws; the use of it is tested in authorize.test.ts, canInvite).
describe('INVITE_NEEDS', () => {
  it('asks team.invite_interviewer for an interviewer and team.manage for a recruiter and an admin', () => {
    expect(INVITE_NEEDS).toEqual({ interviewer: 'team.invite_interviewer', recruiter: 'team.manage', admin: 'team.manage' })
  })
})

// inviteNeeds: happy = a role gives its table entry; invalid input = a value that is not a role needs team.manage (fail closed); the rest is N/A (one lookup).
describe('inviteNeeds', () => {
  it('gives the permission of the role, and team.manage for a value that is not a role', () => {
    for (const r of ['interviewer', 'recruiter', 'admin'] as const) expect(inviteNeeds(r)).toBe(INVITE_NEEDS[r])
    for (const v of ['guest', '', 'Admin', null, undefined, 5, ['admin']]) expect(inviteNeeds(v), JSON.stringify(v)).toBe('team.manage')
  })
})

// rolesWith: happy = each permission's roles, written by hand from EXPECTED; variants = a company, an interview and a self scope; boundaries = one role, all roles;
// invalid input and error contract are N/A (the argument is a Permission, a type); empty = a permission nobody holds is not in the map, so none exists to test.
describe('rolesWith', () => {
  it('lists the roles that hold the permission, for every permission of the table', () => {
    for (const p of PERMISSIONS) {
      const want = ROLE_ORDER.filter((_, i) => EXPECTED[p][i] !== null)
      expect([...rolesWith(p)].sort(), p).toEqual([...want].sort())
    }
  })

  it('names the admin alone for team.manage and all three roles for account.self', () => {
    expect(rolesWith('team.manage')).toEqual(['admin'])
    expect([...rolesWith('account.self')].sort()).toEqual(['admin', 'interviewer', 'recruiter'])
  })
})
