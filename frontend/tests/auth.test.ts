/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  getToken,
  setToken,
  removeToken,
  markSession,
  hasSession,
  postLoginPath,
  getStoredUser,
  setStoredUser,
  SESSION_NOTE,
  SESSION_MAX_AGE,
  tokenIsStale,
} from '@/lib/auth'
import type { StoredUser } from '@/lib/auth'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Two stores that must move together: localStorage holds the access token
 * (read by apiFetch for the Bearer header), and the `synthire_session` cookie
 * holds only the ROLE so Next middleware can gate routes. A cookie left behind
 * after logout keeps middleware letting the user in.
 *
 * SYN-007: the gate cookie used to be called `synthire_token` — the same name
 * as the backend's HttpOnly 15-minute access cookie. On localhost the two
 * collided (cookies ignore the port, and script cannot overwrite an HttpOnly
 * cookie), so the gate disappeared 15 minutes after login. It also lasted 24 h
 * against a 30-day session.
 */

const cookieHas = (value: string) => document.cookie.includes(value)
/** A token shaped like the backend's: the role sits in the unverified payload. */
const jwt = (payload: unknown) => `header.${btoa(JSON.stringify(payload))}.sig`

const user: StoredUser = {
  id: 'u1',
  email: 'a@b.c',
  name: 'Ada',
  role: 'recruiter',
  company_id: 'co1',
}

beforeEach(() => {
  localStorage.clear()
  // happy-dom keeps cookies between tests; expire anything left over.
  for (const c of document.cookie.split(';')) {
    document.cookie = `${c.split('=')[0].trim()}=; path=/; max-age=0`
  }
})

describe('setToken / getToken', () => {
  it('round-trips through localStorage', () => {
    setToken('tok123')
    expect(getToken()).toBe('tok123')
  })

  it('writes the gate cookie with the role only — never the token', () => {
    const token = jwt({ role: 'recruiter' })
    setToken(token)
    expect(cookieHas('synthire_session=recruiter')).toBe(true)
    expect(cookieHas(token), 'the token must not be readable from a cookie').toBe(false)
    expect(cookieHas('synthire_token='), 'must not reuse the backend cookie name').toBe(false)
  })

  it('returns null when nothing is stored', () => {
    expect(getToken()).toBeNull()
  })

  it('overwrites rather than appending on re-login', () => {
    setToken(jwt({ role: 'recruiter' }))
    const second = jwt({ role: 'interviewer' })
    setToken(second)
    expect(getToken()).toBe(second)
    expect(cookieHas('synthire_session=interviewer')).toBe(true)
    expect(cookieHas('synthire_session=recruiter')).toBe(false)
  })

  // The payload is not verified here; anything but a known role writes no gate.
  it('writes no gate cookie for a token without a usable role', () => {
    for (const token of ['not-a-jwt', 'a.b', jwt({ role: 'superuser' }), jwt({}), jwt(null), jwt('recruiter'), 'a.!!!.c', '']) {
      setToken(token)
      expect(hasSession(), `token=${token.slice(0, 24)}`).toBe(false)
    }
  })
})

describe('markSession / hasSession', () => {
  it('marks a session for each real role', () => {
    for (const role of ['recruiter', 'interviewer', 'admin'] as const) {
      markSession(role)
      expect(cookieHas(`synthire_session=${role}`), role).toBe(true)
      expect(hasSession(), role).toBe(true)
    }
  })

  it('reports no session when the cookie is absent', () => {
    expect(hasSession()).toBe(false)
  })

  // A hand-edited cookie must not count: the login page forwards only when the
  // gate will let the user through, or the two would bounce off each other.
  it('does not count a cookie holding anything but a real role', () => {
    for (const value of ['superuser', '1', 'true', 'recruiter2', 'RECRUITER']) {
      document.cookie = `synthire_session=${value}; path=/`
      expect(hasSession(), value).toBe(false)
    }
  })
})

describe('removeToken', () => {
  it('clears BOTH stores — a surviving cookie would keep middleware fooled', () => {
    setToken(jwt({ role: 'recruiter' }))
    setStoredUser(user)
    removeToken()

    expect(getToken()).toBeNull()
    expect(getStoredUser()).toBeNull()
    // happy-dom keeps an expired cookie's name with an empty value, so assert on
    // the value; a real browser removes it (checked in the live pass).
    expect(hasSession()).toBe(false)
    expect(cookieHas('synthire_session=recruiter')).toBe(false)
  })

  it('also clears the pre-SYN-007 gate cookie left in upgraded browsers', () => {
    document.cookie = 'synthire_token=old-token; path=/'
    removeToken()
    expect(cookieHas('synthire_token=old-token')).toBe(false)
  })

  it('is safe to call when nothing is stored', () => {
    expect(() => removeToken()).not.toThrow()
    expect(getToken()).toBeNull()
  })
})

describe('stored user', () => {
  it('round-trips', () => {
    setStoredUser(user)
    expect(getStoredUser()).toEqual(user)
  })

  it('returns null when absent', () => {
    expect(getStoredUser()).toBeNull()
  })

  // The value is attacker-writable via devtools, and a throw here would break
  // every page that reads the session on mount.
  it('returns null instead of throwing on corrupt JSON', () => {
    localStorage.setItem('synthire_user', '{not json')
    expect(() => getStoredUser()).not.toThrow()
    expect(getStoredUser()).toBeNull()
  })

  it('does not throw on an empty or non-object value', () => {
    for (const raw of ['', 'null', '[]', '"str"', '42']) {
      localStorage.setItem('synthire_user', raw)
      expect(() => getStoredUser(), `raw=${raw}`).not.toThrow()
    }
  })
})

describe('postLoginPath', () => {
  it('returns the page the user was heading for', () => {
    expect(postLoginPath('/jobs/abc')).toBe('/jobs/abc')
    expect(postLoginPath('/candidates?stage=new')).toBe('/candidates?stage=new')
  })

  it('falls back to the dashboard when there is nowhere to return to', () => {
    for (const from of [null, undefined, '']) expect(postLoginPath(from)).toBe('/dashboard')
  })

  // ?from= is attacker-controlled (a crafted login link). These all start with
  // "/" or look like paths, but would leave the site.
  it('refuses anything that is not a path on this site', () => {
    for (const from of ['//evil.io', '//evil.io/dashboard', '/\\evil.io', 'https://evil.io', 'javascript:alert(1)', 'dashboard', ' /dashboard']) {
      expect(postLoginPath(from), `"${from}" must be refused`).toBe('/dashboard')
    }
  })
})

/**
 * SYN-083 — the sign-in form had a "Remember me for 30 days" box whose value
 * nothing read: a session lasts the same either way. The form now says how
 * long a session lasts, from the same number the session cookie uses.
 */
describe('SESSION_NOTE', () => {
  it('says how long a session lasts and how to end it', () => {
    expect(SESSION_NOTE).toBe('You stay signed in on this browser for 30 days after your last visit, or until you sign out.')
  })

  // The number on the screen is the API's refresh-token lifetime. It lives in two
  // places; this fails when one of them changes without the other.
  it('names the same length as the API gives a session, in every environment', () => {
    // This file runs in a browser-like environment, where import.meta.url is not a file path; the tests run from frontend/.
    const wrangler = readFileSync(resolve(process.cwd(), '..', 'backend', 'wrangler.toml'), 'utf8')
    const lifetimes = [...wrangler.matchAll(/^REFRESH_TOKEN_EXPIRY_SECONDS = "(\d+)"/gm)].map((m) => Number(m[1]))
    expect(lifetimes.length).toBeGreaterThanOrEqual(3) // dev, staging, production
    for (const seconds of lifetimes) expect(seconds).toBe(SESSION_MAX_AGE)
  })
})

/** The token's role claim is old once the stored role (from /api/auth/me) differs (SYN-166). */
describe('tokenIsStale', () => {
  it('is false for the same role and true for a different one', () => {
    expect(tokenIsStale(jwt({ role: 'recruiter' }), 'recruiter')).toBe(false)
    expect(tokenIsStale(jwt({ role: 'interviewer' }), 'recruiter')).toBe(true)
    expect(tokenIsStale(jwt({ role: 'recruiter' }), 'admin')).toBe(true)
  })
  it('is false with no token or one that cannot be read (nothing to renew from)', () => {
    for (const t of [null, undefined, '', 'garbage', 'a.b.c', jwt({}), jwt({ role: 'owner' })])
      expect(tokenIsStale(t as string, 'admin'), String(t)).toBe(false)
  })
  it('the app renews the token before it writes the user and the gate from /me', () => {
    const src = readFileSync(resolve(process.cwd(), 'context', 'AuthContext.tsx'), 'utf8')
    // currentUser() renews inside; every write of the user and the gate cookie (markSession) comes after it in the file.
    const renewal = src.indexOf('tokenIsStale(')
    expect(renewal).toBeGreaterThan(-1)
    expect(src.indexOf('markSession(')).toBeGreaterThan(renewal)
    expect(src.indexOf('async function currentUser')).toBeLessThan(renewal)
    expect(src.indexOf('await currentUser()')).toBeGreaterThan(-1)
  })
})
