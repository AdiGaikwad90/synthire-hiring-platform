import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { can, hasCompanyScope, PERMISSIONS } from '@/lib/permissions'
import { roleLabel, roleBadgeVariant } from '@/lib/roles'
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

describe('no screen decides by a role name', () => {
  it('finds no `.role ===` or `.role !==` in components or app', () => {
    const files = [...sourceFiles('components'), ...sourceFiles('app')]
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) expect(read(f), f).not.toMatch(/\.role\s*[!=]==/)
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
