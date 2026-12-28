import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { can, hasCompanyScope, PERMISSIONS, INVITE_NEEDS } from '@/lib/permissions'
import { roleLabel, roleBadgeVariant, roleName, roleChangeNote, ROLES } from '@/lib/roles'
import { ROOT, sourceFiles } from './source-files'

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** The keys of the `GRANTS` object literal in the API's permission map. */
function namesIn(source: string): string[] {
  const body = /export const GRANTS = \{([\s\S]*?)\n\} as const/.exec(source)?.[1] ?? ''
  const names = [...body.matchAll(/^\s*'([a-z_.]+)':/gm)].map((m) => m[1])
  expect(names.length, 'no permission names found in GRANTS').toBeGreaterThan(0)
  return names
}

const recruiter = { permissions: { 'candidates.move': 'company', 'jobs.read': 'company' } }
const interviewer = { permissions: { 'candidates.read': 'interview', 'account.self': 'self' } }

describe('can — happy and variants', () => {
  it('is true for a permission the user holds in any scope', () => {
    expect(can(recruiter, 'candidates.move')).toBe(true)
    expect(can(interviewer, 'candidates.read')).toBe(true)
    expect(can(interviewer, 'account.self')).toBe(true)
  })
  it('is false for a permission the user does not hold', () => {
    expect(can(interviewer, 'candidates.move')).toBe(false)
  })
})

describe('hasCompanyScope', () => {
  it('is true only for the company scope', () => {
    expect(hasCompanyScope(recruiter, 'jobs.read')).toBe(true)
    expect(hasCompanyScope(interviewer, 'candidates.read')).toBe(false)
    expect(hasCompanyScope(interviewer, 'account.self')).toBe(false)
    expect(hasCompanyScope(interviewer, 'team.manage')).toBe(false)
  })
})

describe('can and hasCompanyScope — invalid and empty input', () => {
  it('are false for no user, null, a user saved before the release, null permissions, and an unknown name', () => {
    const holders = [undefined, null, {}, { permissions: null }, { permissions: {} }]
    for (const h of holders) {
      expect(can(h, 'candidates.move'), JSON.stringify(h)).toBe(false)
      expect(hasCompanyScope(h, 'candidates.move'), JSON.stringify(h)).toBe(false)
    }
    // A name the object does not have, including one from the prototype chain.
    expect(can(recruiter, 'nope' as never)).toBe(false)
    expect(can(recruiter, 'toString' as never)).toBe(false)
    expect(hasCompanyScope(recruiter, 'constructor' as never)).toBe(false)
  })
})

describe('can and hasCompanyScope — a held value that is not a scope', () => {
  it('are false when the value is not a non-empty string, and true for the three scopes', () => {
    for (const v of [false, undefined, null, 0, '', {}, true]) {
      const h = { permissions: { 'jobs.read': v } } as never
      expect(can(h, 'jobs.read'), `can ${JSON.stringify(v)}`).toBe(false)
      expect(hasCompanyScope(h, 'jobs.read'), `hasCompanyScope ${JSON.stringify(v)}`).toBe(false)
    }
    for (const v of ['company', 'interview', 'self'])
      expect(can({ permissions: { 'jobs.read': v } }, 'jobs.read'), v).toBe(true)
    expect(hasCompanyScope({ permissions: { 'jobs.read': 'company' } }, 'jobs.read')).toBe(true)
  })
})

describe('PERMISSIONS', () => {
  it('lists 17 names, and they are the API\'s', () => {
    expect(PERMISSIONS).toHaveLength(17)
    expect([...PERMISSIONS].sort()).toEqual(namesIn(read('../backend/src/middleware/permissions.ts')).sort())
  })
})

/**
 * Same pattern as backend/tests/unit/middleware/no-role-names.test.ts (without its guard names).
 * Limitation, pinned here rather than endorsed: not caught are a role destructured into a plain
 * variable (`role === 'admin'`), bracket access (`user['role'] === 'admin'`) and a call result
 * written the other way round or in `switch` / `.includes`. There is no pattern on role literals
 * alone: `previewTab === 'interviewer'` in ScheduleModal.tsx is not a decision about a user's role.
 */
const ROLE_DECISION = /\??\.role\s*[!=]==?|[!=]==?\s*[\w.?]*\.role\b|switch\s*\(\s*[\w.?]*\.role\s*\)|\.includes\(\s*[\w.?]*\.role\s*\)/

describe('no screen decides by a role name', () => {
  it('finds no comparison of a role in components, app or hooks', () => {
    for (const old of [
      "user.role === 'admin'", "user.role !== 'admin'", "'admin' === user.role", "'x' !== user.role", "user?.role === 'admin'",
      "user.role == 'admin'", "user.role != 'admin'", "'admin' == user.role", "'admin' === user?.role", 'switch (user?.role) {',
      "['admin'].includes(user?.role)", 'switch (user.role) {', "['admin'].includes(user.role)",
    ]) expect(old, `the pattern must catch ${old}`).toMatch(ROLE_DECISION)
    expect("previewTab === 'interviewer'").not.toMatch(ROLE_DECISION)
    const files = ['components', 'app', 'hooks'].flatMap((d) => sourceFiles(d, ['.ts', '.tsx']))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) expect(read(f), f).not.toMatch(ROLE_DECISION)
  })
})

describe('INVITE_NEEDS', () => {
  it('has the API\'s three entries', () => {
    const body = /export const INVITE_NEEDS[^{]*\{([\s\S]*?)\n\}/.exec(read('../backend/src/middleware/permissions.ts'))?.[1] ?? ''
    const api = Object.fromEntries([...body.matchAll(/(\w+):\s*'([a-z_.]+)'/g)].map((m) => [m[1], m[2]]))
    expect(Object.keys(api)).toHaveLength(3)
    expect(INVITE_NEEDS).toEqual(api)
    expect([...ROLES].sort()).toEqual(Object.keys(api).sort())
    for (const p of Object.values(INVITE_NEEDS)) expect(PERMISSIONS).toContain(p)
  })
})

describe('roleName and roleChangeNote', () => {
  it('roleName is the API\'s wording, and gives an unknown value back', () => {
    const api = read('../backend/src/types/auth.ts')
    for (const r of ROLES) expect(api, r).toContain(`${r}: '${roleName(r)}'`)
    expect(roleName('owner')).toBe('owner')
    expect(roleName('')).toBe('')
    expect(roleName(null)).toBe('')
  })
  it('roleChangeNote has one sentence a role, and none for an unknown value', () => {
    for (const r of ROLES) expect(roleChangeNote(r), r).toMatch(/\.$/)
    expect(roleChangeNote('admin')).toBe('An admin can invite members with any role and change the role of every member.')
    expect(roleChangeNote('owner')).toBe('')
  })
})

describe('roles', () => {
  it('roleLabel names the three roles, gives an unknown value back, and is empty for nothing', () => {
    expect(roleLabel('admin')).toBe('Admin')
    expect(roleLabel('recruiter')).toBe('Recruiter')
    expect(roleLabel('interviewer')).toBe('Interviewer')
    expect(roleLabel('owner')).toBe('owner')
    expect(roleLabel('')).toBe('')
    expect(roleLabel(null)).toBe('')
    expect(roleLabel(undefined)).toBe('')
  })
  it('roleBadgeVariant is neutral for an interviewer and primary for any other value', () => {
    expect(roleBadgeVariant('interviewer')).toBe('neutral')
    expect(roleBadgeVariant('admin')).toBe('primary')
    expect(roleBadgeVariant('recruiter')).toBe('primary')
    expect(roleBadgeVariant(undefined)).toBe('primary')
  })
})

// A member made an interviewer while a recruiter page is open: the next load of that page renews
// the token and the gate cookie, but middleware.ts has already let the request through on the old
// cookie. Without this redirect the member stays on a recruiter page whose requests are refused,
// until the next navigation (seen in the live pass of SYN-166). Source check: no component rendering here.
describe('the (recruiter) layout sends away a user who holds nothing for the whole company', () => {
  const layout = read('app/(recruiter)/layout.tsx')
  it('goes to /interviewer for a user without the company scope, once the user is known', () => {
    expect(layout).toMatch(/!isLoading && can\(user, 'account\.self'\) && !hasCompanyScope\(user, 'candidates\.read'\)/)
    expect(layout).toMatch(/router\.replace\(['"]\/interviewer['"]\)/)
  })
})
