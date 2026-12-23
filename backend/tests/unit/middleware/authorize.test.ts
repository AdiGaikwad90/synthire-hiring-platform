import { describe, it, expect, vi } from 'vitest'
import type { Context } from 'hono'
import {
  can,
  canInvite,
  invitableRoles,
  hasCompanyScope,
  isRole,
  permit,
  requireInterviewAccess,
  requireOwnInterview,
  requirePermission,
} from '../../../src/middleware/authorize'
import { PERMISSIONS, scopeOf } from '../../../src/middleware/permissions'
import { ROLES, type JWTPayload } from '../../../src/types/auth'

/**
 * Tier A. These are the authorization rules for the whole API, so every guard
 * is run against every permission and every role, plus 'guest' — a validly
 * shaped value the product does not have, which must be DENIED (fail-closed).
 * The expectation of each case comes from the permission map (`scopeOf`), so
 * the guards are tested against the map, not against a second copy of it.
 *
 * Case matrix (TESTING.md §3): happy and variants are the company / self /
 * interview scopes; boundaries are the caller's own id against another id and
 * null; invalid input is an unknown role and non-string role values; the error
 * contract is the 403 with its message. Empty / zero: N/A — a guard has no
 * collection input.
 */

const user = (over: Partial<JWTPayload> = {}): JWTPayload =>
  ({
    sub: 'usr_1',
    email: 'a@b.c',
    name: 'A',
    role: 'recruiter',
    company_id: 'co_1',
    iat: 0,
    exp: 0,
    ...over,
  }) as JWTPayload

// Every role, and values that are not a role (wrong case, empty, invented). A cast: the guards take any token claim.
const ROLE_VALUES = [...ROLES, 'guest', '', 'Recruiter', 'ADMIN', 'Interviewer', 'superuser'] as JWTPayload['role'][]

/** Every (role, permission) pair, with the scope the map gives it. */
const pairs = ROLE_VALUES.flatMap((role) => PERMISSIONS.map((p) => ({ role, p, scope: scopeOf(role, p) })))

const forbidden = (message: string) => expect.objectContaining({ statusCode: 403, message })

describe('the matrix', () => {
  // The loops below follow the map. If the map ever lost a scope, a branch of
  // the guards would go untested without a failure — this says so instead.
  it('holds every scope and the no-grant case, so no branch of a guard goes untested', () => {
    expect(new Set(pairs.map((x) => x.scope))).toEqual(new Set(['company', 'self', 'interview', null]))
  })
})

describe('requirePermission', () => {
  it('requirePermission passes company and self scope and throws 403 for interview scope, no grant and an unknown role', () => {
    for (const { role, p, scope } of pairs) {
      const check = () => requirePermission({ role }, p)
      if (scope === 'company' || scope === 'self') expect(check, `${role} ${p}`).not.toThrow()
      else expect(check, `${role} ${p}`).toThrowError(forbidden('Forbidden: insufficient permissions'))
    }
  })
})

describe('permit — route middleware', () => {
  const ctx = (role: unknown) => ({ get: () => ({ role }) }) as unknown as Context

  // It runs before validators and handlers, so a refusal must stop the chain:
  // nothing after it may parse the body or write.
  it('permit calls next for a permitted role and throws before next for a refused one', async () => {
    for (const { role, p, scope } of pairs) {
      const next = vi.fn(async () => {})
      if (scope === 'company' || scope === 'self') {
        await permit(p)(ctx(role), next)
        expect(next, `${role} ${p}`).toHaveBeenCalledOnce()
      } else {
        await expect(permit(p)(ctx(role), next), `${role} ${p}`).rejects.toMatchObject({ statusCode: 403 })
        expect(next, `${role} ${p} reached the handler`).not.toHaveBeenCalled()
      }
    }
  })
})

describe('requireOwnInterview', () => {
  it('requireOwnInterview: company scope passes for any interviewer id; interview scope passes only for the caller\'s own id; null id, another id and an unknown role are 403', () => {
    for (const { role, p, scope } of pairs) {
      for (const interviewerId of ['usr_1', 'usr_2', null]) {
        const check = () => requireOwnInterview(user({ role, sub: 'usr_1' }), p, interviewerId)
        const passes = scope === 'company' || (scope === 'interview' && interviewerId === 'usr_1')
        if (passes) expect(check, `${role} ${p} ${interviewerId}`).not.toThrow()
        else expect(check, `${role} ${p} ${interviewerId}`).toThrowError(forbidden('Forbidden: you can only access your own interviews'))
      }
    }
  })
})

describe('requireInterviewAccess', () => {
  it('requireInterviewAccess: company scope passes and never calls isAssigned; interview scope calls it once and follows it; no grant is 403 without calling it', async () => {
    const refusal = forbidden('Forbidden: you can only access candidates and jobs from your own interviews')
    for (const { role, p, scope } of pairs) {
      for (const assigned of [true, false]) {
        const isAssigned = vi.fn(async () => assigned)
        const access = requireInterviewAccess(user({ role }), p, isAssigned)
        const label = `${role} ${p} assigned=${assigned}`
        if (scope === 'company') {
          await expect(access, label).resolves.toBeUndefined()
          expect(isAssigned, `${label} must not cost a lookup`).not.toHaveBeenCalled()
        } else if (scope === 'interview') {
          if (assigned) await expect(access, label).resolves.toBeUndefined()
          else await expect(access, label).rejects.toEqual(refusal)
          expect(isAssigned, label).toHaveBeenCalledOnce()
        } else {
          await expect(access, label).rejects.toEqual(refusal)
          expect(isAssigned, `${label} must not cost a lookup`).not.toHaveBeenCalled()
        }
      }
    }
  })

  it('propagates a failed lookup instead of granting access', async () => {
    const boom = new Error('D1 unavailable')
    await expect(requireInterviewAccess(user({ role: 'interviewer' }), 'candidates.read', async () => { throw boom })).rejects.toBe(boom)
  })
})

describe('can and hasCompanyScope', () => {
  it('can is true for a permission held in any scope, hasCompanyScope only for the company scope', () => {
    for (const { role, p, scope } of pairs) {
      expect(can({ role }, p), `can ${role} ${p}`).toBe(scope !== null)
      expect(hasCompanyScope({ role }, p), `hasCompanyScope ${role} ${p}`).toBe(scope === 'company')
    }
  })

  // Fail-closed: an allowlist, not a denylist. A role added later (or a
  // corrupted token claim) gets nothing until the map grants it.
  it('can and hasCompanyScope are false for an unknown role and for a role value that is not a string', () => {
    for (const role of ['', 'guest', 'Recruiter', 'ADMIN', ' admin', 'superuser', null, undefined, 1, {}, ['admin']]) {
      for (const p of PERMISSIONS) {
        expect(can({ role }, p), `can ${JSON.stringify(role)} ${p}`).toBe(false)
        expect(hasCompanyScope({ role }, p), `hasCompanyScope ${JSON.stringify(role)} ${p}`).toBe(false)
      }
    }
  })
})

// canInvite, TESTING.md §3: happy and variants are the three roles against the three invited roles; invalid input is a value that is
// not a role on either side; boundaries and empty are N/A (no range, no collection); error contract is N/A (it answers a boolean, the 403 is thrown by the callers).
describe('canInvite', () => {
  // Hand-written: who may send, send again or withdraw an invitation for which role.
  const EXPECTED: Record<string, Record<string, boolean>> = {
    admin: { admin: true, recruiter: true, interviewer: true },
    recruiter: { admin: false, recruiter: false, interviewer: true },
    interviewer: { admin: false, recruiter: false, interviewer: false },
  }

  it('lets an admin invite any role, a recruiter an interviewer only, and an interviewer nobody', () => {
    for (const [who, row] of Object.entries(EXPECTED))
      for (const [invited, allowed] of Object.entries(row)) expect(canInvite({ role: who }, invited), `${who} invites ${invited}`).toBe(allowed)
  })

  // Fail-closed: an invitation whose stored role is not a role needs team.manage, and a caller that is not a role has nothing.
  it('treats an invited value that is not a role as needing team.manage, and a caller that is not a role as refused', () => {
    for (const invited of ['hiring_manager', '', 'Admin', null, undefined, 5, ['admin']]) {
      expect(canInvite({ role: 'admin' }, invited), `admin invites ${JSON.stringify(invited)}`).toBe(true)
      expect(canInvite({ role: 'recruiter' }, invited), `recruiter invites ${JSON.stringify(invited)}`).toBe(false)
    }
    for (const who of ['guest', '', null, undefined, 1, {}])
      for (const invited of ['interviewer', 'admin', 'guest']) expect(canInvite({ role: who }, invited), `${JSON.stringify(who)} invites ${invited}`).toBe(false)
  })
})

// invitableRoles, TESTING.md §3: happy and variants are the roles; invalid input is a caller that is not a role; empty is the interviewer's empty list;
// boundaries (all roles = null, no clause) are the admin row; error contract is N/A (it answers a list, never throws).
describe('invitableRoles', () => {
  it('lists the roles a caller may invite: null (all) for an admin, interviewer for a recruiter, none for an interviewer and for what is not a role', () => {
    expect(invitableRoles({ role: 'admin' })).toBeNull()
    expect(invitableRoles({ role: 'recruiter' })).toEqual(['interviewer'])
    expect(invitableRoles({ role: 'interviewer' })).toEqual([])
    expect(invitableRoles({ role: 'guest' })).toEqual([])
  })
})

describe('isRole', () => {
  it('accepts exactly the three roles the product has', () => {
    for (const role of ['recruiter', 'interviewer', 'admin']) expect(isRole(role), role).toBe(true)
  })

  it('rejects anything else, including wrong case and non-strings', () => {
    for (const value of ['', 'guest', 'Recruiter', 'ADMIN', ' admin', null, undefined, 1, {}, ['admin']]) {
      expect(isRole(value), `${JSON.stringify(value)} must be rejected`).toBe(false)
    }
  })
})
