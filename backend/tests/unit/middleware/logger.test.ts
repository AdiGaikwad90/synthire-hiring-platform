import { describe, it, expect } from 'vitest'
import { loggablePath } from '../../../src/middleware/logger'

/**
 * SYN-003 — an invitation token is in the path of the lookup route, and it is
 * a credential until used. The request log must not hold it.
 */
describe('loggablePath', () => {
  it('replaces an invitation token with a placeholder', () => {
    expect(loggablePath('/api/auth/invitations/V1StGXR8_Z5jdHi6B-myT')).toBe('/api/auth/invitations/[token]')
  })

  it('leaves every other path as it is', () => {
    for (const path of ['/api/auth/accept-invite', '/api/team/invitations/inv_1', '/api/jobs/abc', '/api/auth/invitations', '/health']) {
      expect(loggablePath(path), path).toBe(path)
    }
  })

  it('hides the token in a path with doubled slashes too — those still reach the log', () => {
    expect(loggablePath('//api/auth/invitations/SECRET')).not.toContain('SECRET')
    expect(loggablePath('/api/auth//invitations//SECRET')).not.toContain('SECRET')
  })

  it('hides a token of any shape, and only that segment', () => {
    expect(loggablePath('/api/auth/invitations/a%2Fb.c~d')).toBe('/api/auth/invitations/[token]')
    expect(loggablePath('/api/auth/invitations/tok/extra')).toBe('/api/auth/invitations/[token]/extra')
  })
})
