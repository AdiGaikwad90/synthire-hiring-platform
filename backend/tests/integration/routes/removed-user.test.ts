import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { hash } from 'bcryptjs'
import worker from '../../../src/index'
import { racing } from '../../setup/racing'
import { hashToken } from '../../../src/middleware/auth'
import type { Env } from '../../../src/types/bindings'
import { createJob } from '../../../src/db/queries/jobs'
import { seedCompany, seedUser, signTestToken, testId, makeJobData, insertCandidate } from '../../setup/factories'

/**
 * SYN-166 (P4, P5). A removed user (`users.status = 'removed'`) cannot sign in,
 * renew a session or use a link made earlier. Case classes: happy = each refusal;
 * positive variants = an active colleague of the same company is untouched;
 * boundaries = a wrong password is still the usual counted 401; invalid input =
 * a malformed body from a removed user is refused with 401 before the validator (own-account routes);
 * empty is N/A (the requests are valid, only the user's status differs);
 * error contract = status + message + nothing written.
 */
const PASSWORD = 'removed user pass 123'
const GONE = 'Your session has ended. Sign in again.'
let passwordHash: string
beforeAll(async () => { passwordHash = await hash(PASSWORD, 4) })

let fetchSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => { fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 })) })
afterEach(() => fetchSpy.mockRestore())

type Json = { success: boolean; data: any; error?: string }
async function call(method: string, path: string, body?: unknown, opts: { token?: string; cookie?: string } = {}, over: Partial<Env> = {}) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: {
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.cookie ? { Cookie: `synthire_refresh=${opts.cookie}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...env, ...over } as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  return { status: res.status, body: (await res.json()) as Json, cookie: res.headers.get('Set-Cookie') }
}

async function setup(role: 'admin' | 'recruiter' | 'interviewer' = 'recruiter') {
  const companyId = await seedCompany(env.DB)
  const email = `${testId('rm')}@example.com`
  const userId = await seedUser(env.DB, companyId, role, { status: 'removed', email, passwordHash })
  const token = await signTestToken(env.JWT_SECRET, { sub: userId, email, role, company_id: companyId })
  return { companyId, email, userId, token }
}
const count = async (sql: string, ...binds: unknown[]) => (await env.DB.prepare(sql).bind(...binds).first<{ n: number }>())!.n
const rlKey = (email: string) => `rl:login:${email}`
const sessionRow = (userId: string, tokenHash: string) =>
  env.DB.prepare('INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(testId('rt'), userId, tokenHash, Math.floor(Date.now() / 1000) + 3600, Math.floor(Date.now() / 1000)).run()

describe('removed user — login', () => {
  it('right password: 403 with the reason, no session, no cookie, counter untouched', async () => {
    const u = await setup()
    await env.KV_CACHE.put(rlKey(u.email), '2')
    const res = await call('POST', '/api/auth/login', { email: u.email, password: PASSWORD })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('This account was removed from its company. Ask an admin of your company to bring it back.')
    expect(res.body.data?.token).toBeUndefined()
    expect(res.cookie).toBeNull()
    expect(await count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ?', u.userId)).toBe(0)
    expect(await env.KV_CACHE.get(rlKey(u.email))).toBe('2')
  })

  it('wrong password: the usual 401, counted as usual', async () => {
    const u = await setup()
    const res = await call('POST', '/api/auth/login', { email: u.email, password: 'not the password' })
    expect(res.status).toBe(401)
    expect(res.body.error).toBe('Invalid email or password')
    expect(res.cookie).toBeNull()
    expect(await env.KV_CACHE.get(rlKey(u.email))).toBe('1')
  })
})

describe('removed user — refresh', () => {
  it('a live token: 401, no new token row, no cookie', async () => {
    const u = await setup()
    await sessionRow(u.userId, await hashToken('live-refresh-token'))
    const res = await call('POST', '/api/auth/refresh', undefined, { cookie: 'live-refresh-token' })
    expect(res.status).toBe(401)
    expect(res.body.error).toBe('Invalid or expired refresh token')
    expect(res.cookie).toBeNull()
    expect(await count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ?', u.userId)).toBe(1)
    expect(await count('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL', u.userId)).toBe(1)
  })
})

describe('removed user — own account routes', () => {
  it('GET /me, PATCH /me and POST /email-change answer 401 and write nothing', async () => {
    const u = await setup()
    const get = await call('GET', '/api/auth/me', undefined, { token: u.token })
    const patch = await call('PATCH', '/api/auth/me', { name: 'Renamed' }, { token: u.token })
    const change = await call('POST', '/api/auth/email-change', { email: 'new@example.com', password: PASSWORD }, { token: u.token })
    for (const res of [get, patch, change]) {
      expect(res.status).toBe(401)
      expect(res.body.error).toBe(GONE)
    }
    expect((await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(u.userId).first<{ name: string }>())!.name).toBe('Test recruiter')
    expect(await count('SELECT COUNT(*) AS n FROM email_changes WHERE user_id = ?', u.userId)).toBe(0)
    expect(await count('SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ?', 'new@example.com')).toBe(0)
  })
})

describe('removed user — refused before the validator', () => {
  it('PATCH /me and POST /email-change with a malformed body answer 401, not 422', async () => {
    const u = await setup()
    const patch = await call('PATCH', '/api/auth/me', { name: '' }, { token: u.token })
    const change = await call('POST', '/api/auth/email-change', { email: 'not an address' }, { token: u.token })
    for (const res of [patch, change]) {
      expect(res.status).toBe(401)
      expect(res.body.error).toBe(GONE)
    }
  })
})

describe('removed user — password reset', () => {
  it('forgot-password: the same 200 and message as for an unknown address; no row, no email', async () => {
    const u = await setup()
    const unknown = await call('POST', '/api/auth/forgot-password', { email: `${testId('nobody')}@example.com` })
    const res = await call('POST', '/api/auth/forgot-password', { email: u.email })
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual(unknown.body.data)
    expect(await count('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ?', u.userId)).toBe(0)
    expect(await count('SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ?', u.email)).toBe(0)
    expect(await env.KV_CACHE.get(`rl:reset:${u.email}`)).toBe('1')
  })

  it('a link made earlier: check and reset answer 404 and the password does not change', async () => {
    const u = await setup()
    const token = 'reset-link-made-earlier'
    await env.DB.prepare('INSERT INTO password_resets (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .bind(testId('pr'), u.userId, await hashToken(token), new Date().toISOString(), new Date(Date.now() + 3_600_000).toISOString()).run()
    const check = await call('POST', '/api/auth/reset-password/check', { token })
    const reset = await call('POST', '/api/auth/reset-password', { token, password: 'a brand new password' })
    for (const res of [check, reset]) {
      expect(res.status).toBe(404)
      expect(res.body.error).toBe('This reset link is not valid. Ask for a new one.')
    }
    expect((await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(u.userId).first<{ password_hash: string }>())!.password_hash).toBe(passwordHash)
    expect(await count('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND used_at IS NULL', u.userId)).toBe(1)
  })
})

describe('removed user — address change link', () => {
  it('a link made earlier: 404 and the address does not change', async () => {
    const u = await setup()
    const token = 'email-link-made-earlier'
    await env.DB.prepare('INSERT INTO email_changes (id, user_id, new_email, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(testId('ec'), u.userId, 'moved@example.com', await hashToken(token), new Date().toISOString(), new Date(Date.now() + 3_600_000).toISOString()).run()
    const res = await call('POST', '/api/auth/email-change/confirm', { token })
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('This link is not valid. Ask for a new one from your account page.')
    expect((await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(u.userId).first<{ email: string }>())!.email).toBe(u.email)
    expect(await count('SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ?', u.email)).toBe(0)
  })
})

describe('removed user — team and audit routes, and the limit of a token already given', () => {
  it('/api/team/members and /api/audit-log answer 401 to a token still valid', async () => {
    const u = await setup('admin')
    const other = await seedUser(env.DB, u.companyId, 'recruiter')
    for (const path of ['/api/team', '/api/audit-log']) {
      const res = await call('GET', path, undefined, { token: u.token })
      expect(res.status, path).toBe(401)
      expect(res.body.error, path).toBe(GONE)
    }
    const write = await call('PATCH', `/api/team/members/${other}`, { role: 'interviewer' }, { token: u.token })
    expect(write.status).toBe(401)
    expect(write.body.error).toBe(GONE)
    expect((await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(other).first<{ role: string }>())!.role).toBe('recruiter')
  })

  it("a hiring route still answers a removed user's token until it expires — reads and writes", async () => {
    // This pins the limit of C9 (at most 15 minutes); it is not the wished behaviour. Routes the token alone decides
    // (jobs, candidates, interviews ...) answer a removed user's token, for reads AND writes, until the token expires.
    const u = await setup('recruiter')
    const res = await call('GET', '/api/jobs', undefined, { token: u.token })
    expect(res.status).toBe(200)
    const job = (await createJob(env.DB, makeJobData(u.companyId, u.userId))).id
    const candidate = await insertCandidate(env.DB, u.companyId, job, 'Dana Cho')
    const write = await call('PATCH', `/api/candidates/${candidate}`, { status: 'shortlisted' }, { token: u.token })
    expect(write.status).toBe(200)
    expect(await env.DB.prepare('SELECT status FROM candidates WHERE id = ?').bind(candidate).first()).toEqual({ status: 'shortlisted' })
  })
})

describe('an active user of the same company is not affected', () => {
  it('signs in, renews, reads and renames themselves, and gets a reset link', async () => {
    const u = await setup()
    const email = `${testId('ok')}@example.com`
    const id = await seedUser(env.DB, u.companyId, 'recruiter', { email, passwordHash, name: 'Active One' })
    const login = await call('POST', '/api/auth/login', { email, password: PASSWORD })
    expect(login.status).toBe(200)
    const refreshToken = /synthire_refresh=([^;]+)/.exec(login.cookie ?? '')![1]
    const token = login.body.data.token as string
    expect((await call('POST', '/api/auth/refresh', undefined, { cookie: refreshToken })).status).toBe(200)
    expect((await call('GET', '/api/auth/me', undefined, { token })).body.data.email).toBe(email)
    expect((await call('PATCH', '/api/auth/me', { name: 'Renamed' }, { token })).body.data.name).toBe('Renamed')
    await call('POST', '/api/auth/forgot-password', { email })
    expect(await count('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ?', id)).toBe(1)
  })
})

describe('a user removed between the link lookup and the batch', () => {
  const remove = (userId: string) => () => env.DB.prepare("UPDATE users SET status = 'removed' WHERE id = ?").bind(userId).run()

  it('reset-password: 410, the password does not change, the link stays unused', async () => {
    const companyId = await seedCompany(env.DB)
    const email = `${testId('race')}@example.com`
    const userId = await seedUser(env.DB, companyId, 'recruiter', { email, passwordHash })
    const token = 'reset-link-race'
    await env.DB.prepare('INSERT INTO password_resets (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .bind(testId('pr'), userId, await hashToken(token), new Date().toISOString(), new Date(Date.now() + 3_600_000).toISOString()).run()
    const res = await call('POST', '/api/auth/reset-password', { token, password: 'a brand new password' }, {}, racing(remove(userId)))
    expect(res.status).toBe(410)
    expect(res.body.error).toBe('This reset link can no longer be used. Ask for a new one.')
    expect((await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(userId).first<{ password_hash: string }>())!.password_hash).toBe(passwordHash)
    expect(await count('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND used_at IS NULL', userId)).toBe(1)
  })

  it('email-change/confirm: 410, the address does not change, no notice is queued', async () => {
    const companyId = await seedCompany(env.DB)
    const email = `${testId('race')}@example.com`
    const userId = await seedUser(env.DB, companyId, 'recruiter', { email, passwordHash })
    const token = 'email-link-race'
    await env.DB.prepare('INSERT INTO email_changes (id, user_id, new_email, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(testId('ec'), userId, 'raced@example.com', await hashToken(token), new Date().toISOString(), new Date(Date.now() + 3_600_000).toISOString()).run()
    const res = await call('POST', '/api/auth/email-change/confirm', { token }, {}, racing(remove(userId)))
    expect(res.status).toBe(410)
    expect(res.body.error).toBe('This link has already been used.')
    expect((await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(userId).first<{ email: string }>())!.email).toBe(email)
    expect(await count('SELECT COUNT(*) AS n FROM email_queue WHERE recipient_email = ?', email)).toBe(0)
  })
})
