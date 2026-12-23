import { describe, it, expect, beforeAll } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { hash } from 'bcryptjs'
import { seedCompanyAndRecruiter, seedUser, signTestToken, authHeader, makeJobData, testId } from '../../setup/factories'
import { permissionsOf } from '../../../src/middleware/permissions'
import { createJob } from '../../../src/db/queries/jobs'

/**
 * Tier B cross-cutting contract, applied to every protected router.
 *
 * This is the matrix TESTING.md §3 requires: no token, bad token, expired
 * token, wrong tenant, wrong role. It runs through SELF.fetch() so the real
 * Hono app, the real auth middleware and the real D1 are all in the path.
 *
 * Worth having because auth here is registered PER ROUTER, not globally — a new
 * router that forgets `router.use('*', authMiddleware)` is silently public.
 * The `every protected route rejects an anonymous request` case below is the
 * guard against that recurring.
 */

const PROTECTED = [
  '/api/jobs',
  '/api/candidates',
  '/api/interviews',
  '/api/interview-types',
  '/api/analytics/summary',
  '/api/analytics/rounds',
] as const

let secret: string
let companyId: string
let recruiterId: string
let recruiterToken: string

beforeAll(async () => {
  secret = env.JWT_SECRET
  ;({ companyId, recruiterId } = await seedCompanyAndRecruiter(env.DB))
  recruiterToken = await signTestToken(secret, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
})

describe('unauthenticated access', () => {
  for (const path of PROTECTED) {
    it(`401s an anonymous request to ${path}`, async () => {
      const res = await SELF.fetch(`https://test.local${path}`)
      expect(res.status, `${path} must not be public`).toBe(401)
    })
  }

  it('leaves genuinely public routes open', async () => {
    const res = await SELF.fetch('https://test.local/health')
    expect(res.status).toBe(200)
  })
})

describe('malformed and hostile credentials', () => {
  const bad: [string, string][] = [
    ['garbage', 'Bearer not-a-jwt'],
    ['empty bearer', 'Bearer '],
    ['missing scheme', 'abc.def.ghi'],
    ['wrong scheme', 'Basic dXNlcjpwYXNz'],
    ['alg-none style forgery', 'Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.'],
  ]

  for (const [label, header] of bad) {
    it(`401s ${label}`, async () => {
      const res = await SELF.fetch('https://test.local/api/jobs', {
        headers: { Authorization: header },
      })
      expect(res.status).toBe(401)
    })
  }

  it('401s a token signed with the wrong secret', async () => {
    const forged = await signTestToken('a-completely-different-secret-32-chars-long', {
      company_id: companyId,
    })
    const res = await SELF.fetch('https://test.local/api/jobs', { headers: authHeader(forged) })
    expect(res.status).toBe(401)
  })
})

/**
 * SYN-068. The middleware read the `synthire_token` cookie FIRST and the header
 * second, and login, signup and refresh still issued that cookie. The browser
 * never gets it (the frontend forwarder drops it), so it was only a second way
 * in: a cookie credential on a cross-site API is what cross-site request
 * forgery needs, and "cookie first" let a stale cookie outrank a fresh header.
 */
describe('the access cookie is not a credential (SYN-068)', () => {
  it('hostile: 401s a valid token sent only as the synthire_token cookie', async () => {
    const res = await SELF.fetch('https://test.local/api/jobs', { headers: { Cookie: `synthire_token=${recruiterToken}` } })
    expect(res.status).toBe(401)
  })

  it('uses the Authorization header when a stale cookie is also sent', async () => {
    const res = await SELF.fetch('https://test.local/api/jobs', {
      headers: { ...authHeader(recruiterToken), Cookie: 'synthire_token=stale.not.valid' },
    })
    expect(res.status).toBe(200)
  })

  it('signup, login, refresh and logout set no synthire_token cookie', async () => {
    const email = `${testId('syn068')}@example.com`.toLowerCase()
    const password = 'header only 123'
    const post = (path: string, body?: unknown, cookie?: string) => SELF.fetch(`https://test.local/api/auth/${path}`, {
      method: 'POST',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const signup = await post('signup', { email, password, name: 'Hedda Header', company_name: 'Header Co' })
    const login = await post('login', { email, password })
    const refreshCookie = /synthire_refresh=[^;]+/.exec(login.headers.get('Set-Cookie') ?? '')![0]
    const refresh = await post('refresh', undefined, refreshCookie)
    const logout = await post('logout', undefined, /synthire_refresh=[^;]+/.exec(refresh.headers.get('Set-Cookie') ?? '')![0])
    for (const [name, res] of [['signup', signup], ['login', login], ['refresh', refresh], ['logout', logout]] as const) {
      expect(res.status, name).toBeLessThan(300)
      expect(res.headers.get('Set-Cookie') ?? '', `${name} must not set the access cookie`).not.toContain('synthire_token')
    }
  })
})

describe('POST /api/auth/signup — the first user of a new company is its admin', () => {
  it('answers role admin with team.manage, and stores an active admin', async () => {
    const email = `${testId('su')}@example.com`.toLowerCase()
    const res = await SELF.fetch('https://test.local/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'first admin 123', name: 'Ada Admin', company_name: 'Admin Co' }),
    })
    expect(res.status).toBe(201)
    const { user } = ((await res.json()) as { data: { user: { role: string; permissions: Record<string, string> } } }).data
    expect(user.role).toBe('admin')
    expect(Object.keys(user.permissions)).toContain('team.manage')
    expect(user.permissions).toEqual(permissionsOf('admin'))
    const row = await env.DB.prepare('SELECT role, status FROM users WHERE email = ?').bind(email).first()
    expect(row).toEqual({ role: 'admin', status: 'active' })
  })
})

describe('authenticated happy path', () => {
  it('200s with a valid recruiter token and returns the standard envelope', async () => {
    const res = await SELF.fetch('https://test.local/api/jobs', { headers: authHeader(recruiterToken) })
    expect(res.status).toBe(200)

    const body = await res.json<{ success: boolean; data: unknown; error: unknown }>()
    expect(body.success).toBe(true)
    expect(body.error).toBeNull()
    expect(body).toHaveProperty('data')
  })
})

describe('tenant isolation', () => {
  it('does not leak another company\'s jobs', async () => {
    const mine = await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Mine' }))

    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(secret, {
      sub: other.recruiterId,
      company_id: other.companyId,
      role: 'recruiter',
    })

    const res = await SELF.fetch('https://test.local/api/jobs', { headers: authHeader(otherToken) })
    expect(res.status).toBe(200)

    const body = await res.json<{ data: { items: { id: string }[] } }>()
    const ids = (body.data.items ?? []).map((j) => j.id)
    expect(ids, 'a job leaked across tenants').not.toContain(mine.id)
  })

  it('404s a direct fetch of another company\'s job by id', async () => {
    const mine = await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Secret' }))
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(secret, {
      sub: other.recruiterId,
      company_id: other.companyId,
      role: 'recruiter',
    })

    const res = await SELF.fetch(`https://test.local/api/jobs/${mine.id}`, {
      headers: authHeader(otherToken),
    })
    expect([403, 404]).toContain(res.status)
  })
})

describe('role scoping', () => {
  const asInterviewer = () => signTestToken(secret, { company_id: companyId, role: 'interviewer' })

  it('403s an interviewer on a guarded analytics route', async () => {
    const res = await SELF.fetch('https://test.local/api/analytics/email-stats', {
      headers: authHeader(await asInterviewer()),
    })
    expect(res.status).toBe(403)
  })

  it('allows a recruiter the same route', async () => {
    const res = await SELF.fetch('https://test.local/api/analytics/email-stats', {
      headers: authHeader(recruiterToken),
    })
    expect(res.status).toBe(200)
  })

  // Previously only 3 of 8 analytics routes carried the guard, so /funnel,
  // /time-to-hire, /summary, /activity and /sources were reachable by an
  // interviewer — a role scoped to its own interviews. The guard now sits on
  // the router, so a new endpoint inherits it and cannot be missed.
  it('403s an interviewer on EVERY analytics route', async () => {
    const token = await asInterviewer()
    const routes = [
      '/api/analytics/summary',
      '/api/analytics/funnel',
      '/api/analytics/time-to-hire',
      '/api/analytics/activity',
      '/api/analytics/sources',
      '/api/analytics/rounds',
      '/api/analytics/email-stats',
      '/api/analytics/r2-usage',
      '/api/analytics/quota-usage',
    ]
    for (const path of routes) {
      const res = await SELF.fetch(`https://test.local${path}`, { headers: authHeader(token) })
      expect(res.status, `${path} leaks company-wide analytics to an interviewer`).toBe(403)
    }
  })

  it('still allows a recruiter through all of them', async () => {
    for (const path of ['/api/analytics/summary', '/api/analytics/funnel', '/api/analytics/activity']) {
      const res = await SELF.fetch(`https://test.local${path}`, { headers: authHeader(recruiterToken) })
      expect(res.status, `${path} broke for recruiters`).toBe(200)
    }
  })
})

describe('the public user carries the caller\'s permissions', () => {
  const PASSWORD = 'permissions password 123'
  const post = (path: string, init: RequestInit) => SELF.fetch(`https://test.local${path}`, { method: 'POST', ...init })

  async function signedIn(role: 'admin' | 'recruiter' | 'interviewer') {
    const id = await seedUser(env.DB, companyId, role)
    await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hash(PASSWORD, 4), id).run()
    const res = await post('/api/auth/login', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${id}@test.local`, password: PASSWORD }),
    })
    expect(res.status).toBe(200)
    const cookie = /synthire_refresh=[^;]+/.exec(res.headers.get('Set-Cookie') ?? '')![0]
    const body = await res.json<{ data: { user: { permissions: unknown }; token: string } }>()
    return { login: body.data.user.permissions, token: body.data.token, cookie }
  }

  for (const role of ['admin', 'recruiter', 'interviewer'] as const) {
    it(`login, refresh and GET /api/auth/me carry the ${role}'s permissions, equal to permissionsOf(role)`, async () => {
      const s = await signedIn(role)
      const want = permissionsOf(role)
      expect(s.login).toEqual(want)

      const refreshed = await post('/api/auth/refresh', { headers: { Cookie: s.cookie } })
      expect(refreshed.status).toBe(200)
      expect((await refreshed.json<{ data: { user: { permissions: unknown } } }>()).data.user.permissions).toEqual(want)

      const me = await SELF.fetch('https://test.local/api/auth/me', { headers: authHeader(s.token) })
      expect((await me.json<{ data: { permissions: unknown } }>()).data.permissions).toEqual(want)
    })
  }

  it('an admin\'s answer has team.manage and a recruiter\'s does not', async () => {
    const admin = (await signedIn('admin')).login as Record<string, string>
    const recruiter = (await signedIn('recruiter')).login as Record<string, string>
    expect(admin['team.manage']).toBe('company')
    expect(recruiter).not.toHaveProperty('team.manage')
  })
})
