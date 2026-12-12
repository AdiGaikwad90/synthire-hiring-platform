import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * SYN-086 — sign-up starts a session at the API (it sets the 30-day refresh
 * cookie). The form used to drop the access token and say "Please sign in",
 * yet a reload of /login signed the user in without a password. The form now
 * keeps the session and opens the app, as sign-in does. Component rendering is
 * out of scope for this suite (CLAUDE.md), so the source is read.
 */
const form = readFileSync(join(__dirname, '../components/(auth)/SignupForm.tsx'), 'utf8')

describe('SignupForm — after a successful sign-up', () => {
  it('keeps the session the API started', () => {
    expect(form).not.toMatch(/removeToken\s*\(/)
  })

  it('does not ask the user to sign in again', () => {
    expect(form).not.toMatch(/please sign in/i)
  })

  it('opens the app the way sign-in does', () => {
    expect(form).toMatch(/window\.location\.href\s*=\s*postLoginPath\(/)
  })
})
