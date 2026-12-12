import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { hashToken } from '../../../src/middleware/auth'
import type { Env } from '../../../src/types/bindings'
import { testId } from '../../setup/factories'

/**
 * SYN-049. A refresh token rotates on use, but presenting a used one only
 * answered 401: a thief who used a stolen token first kept the session, and the
 * real user was the one signed out. The rotation was also three separate
 * statements, so two refreshes of one token at the same moment both got a new
 * token, and a refresh already past its lookup could issue one after a
 * password reset revoked them all.
 *
 * Now the rotation is one conditional batch (a token rotates once), a token
 * replaced less than REUSE_GRACE seconds ago gets an access token only (two
 * tabs refreshing at once), and a replaced token presented later signs every
 * session of the user out and is reported.
 */
const REUSE_GRACE = 30

let errors: ReturnType<typeof vi.spyOn>
beforeEach(() => { errors = vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => errors.mockRestore())

async function call(path: string, cookie?: string, body?: unknown) {
  const ctx = createExecutionContext()
  const headers: Record<string, string> = {}
  if (cookie !== undefined) headers.Cookie = `synthire_refresh=${cookie}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    env as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  const cookies = res.headers.get('Set-Cookie') ?? ''
  return {
    status: res.status,
    body: (await res.json()) as { success: boolean; data: any; error?: string },
    refresh: /synthire_refresh=([^;]+)/.exec(cookies)?.[1] ?? null,
  }
}
const refresh = (token: string) => call('/api/auth/refresh', token)

const PASSWORD = 'refresh password 123'
async function signUp() {
  const email = `${testId('refresh')}@example.com`.toLowerCase()
  const res = await call('/api/auth/signup', undefined, { email, password: PASSWORD, name: 'Riley Rotate', company_name: 'Rotate Co' })
  expect(res.status).toBe(201)
  return { email, userId: res.body.data.user.id as string, token: res.refresh! }
}
const login = async (email: string) => (await call('/api/auth/login', undefined, { email, password: PASSWORD })).refresh!

const liveTokens = async (userId: string) =>
  ((await env.DB.prepare('SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL').bind(userId).first<{ n: number }>())!.n)
/** Moves a token's revocation into the past, as if `seconds` had gone by since it was replaced. */
async function age(token: string, seconds: number) {
  await env.DB.prepare('UPDATE refresh_tokens SET revoked_at = revoked_at - ? WHERE token_hash = ?').bind(seconds, await hashToken(token)).run()
}
const reported = () => errors.mock.calls.some((args: unknown[]) => String(args[0]).includes('refresh token was used again'))

describe('POST /api/auth/refresh — rotation (SYN-049)', () => {
  it('replaces the token: the new one works and the user still has one live token', async () => {
    const u = await signUp()
    const r = await refresh(u.token)
    expect(r.status).toBe(200)
    expect(r.body.data.token).toEqual(expect.any(String))
    expect(r.refresh).not.toBe(u.token)
    expect(await liveTokens(u.userId)).toBe(1)
    expect((await refresh(r.refresh!)).status).toBe(200)
  })

  it('rotates a token once when two refreshes of it arrive at the same moment', async () => {
    const u = await signUp()
    const both = await Promise.all([refresh(u.token), refresh(u.token)])
    // Both tabs keep working: one gets the new refresh token, the other an access token only.
    expect(both.map((r) => r.status)).toEqual([200, 200])
    expect(both.every((r) => typeof r.body.data.token === 'string')).toBe(true)
    expect(both.filter((r) => r.refresh !== null)).toHaveLength(1)
    expect(await liveTokens(u.userId)).toBe(1)
    expect(reported()).toBe(false)
  })

  it(`gives an access token, and no new refresh token, for a token replaced less than ${REUSE_GRACE} s ago`, async () => {
    const u = await signUp()
    const first = await refresh(u.token)
    await age(u.token, REUSE_GRACE - 5)
    const late = await refresh(u.token)
    expect(late.status).toBe(200)
    expect(late.body.data.token).toEqual(expect.any(String))
    expect(late.refresh).toBeNull()
    expect((await refresh(first.refresh!)).status).toBe(200) // the other tab's session is untouched
  })
})

describe('POST /api/auth/refresh — a replaced token used again (SYN-049)', () => {
  it('signs every session of the user out and reports it', async () => {
    const u = await signUp()
    const next = (await refresh(u.token)).refresh!
    const otherDevice = await login(u.email)
    await age(u.token, REUSE_GRACE + 1)

    const reuse = await refresh(u.token)
    expect(reuse.status).toBe(401)
    expect(reuse.refresh).toBeNull()
    expect(await liveTokens(u.userId)).toBe(0)
    expect((await refresh(next)).status).toBe(401)
    expect((await refresh(otherDevice)).status).toBe(401)
    expect(reported()).toBe(true)
  })

  it('fires once: a later replay of the same token is an ordinary 401 and leaves the new sign-in alone', async () => {
    const u = await signUp()
    await refresh(u.token)
    await age(u.token, REUSE_GRACE + 1)
    await refresh(u.token) // detected: every session out
    const fresh = await login(u.email)
    errors.mockClear()
    expect((await refresh(u.token)).status).toBe(401)
    expect((await refresh(fresh)).status).toBe(200)
    expect(reported()).toBe(false)
  })

  it('a token replaced before a password reset cannot sign out the sessions started after it', async () => {
    const u = await signUp()
    await refresh(u.token)
    await age(u.token, REUSE_GRACE + 1)
    expect((await call('/api/auth/forgot-password', undefined, { email: u.email })).status).toBe(200)
    const mail = await env.DB.prepare("SELECT template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'password_reset' ORDER BY rowid DESC LIMIT 1").bind(u.email).first<{ template_data: string }>()
    const resetToken = (JSON.parse(mail!.template_data) as { resetUrl: string }).resetUrl.split('/reset-password/')[1]
    expect((await call('/api/auth/reset-password', undefined, { token: resetToken, password: 'after reset 456' })).status).toBe(200)
    const fresh = (await call('/api/auth/login', undefined, { email: u.email, password: 'after reset 456' })).refresh!
    expect((await refresh(u.token)).status).toBe(401)
    expect((await refresh(fresh)).status).toBe(200)
    expect(reported()).toBe(false)
  })

  it('leaves other users signed in', async () => {
    const thief = await signUp()
    const bystander = await signUp()
    await refresh(thief.token)
    await age(thief.token, REUSE_GRACE + 1)
    await refresh(thief.token)
    expect((await refresh(bystander.token)).status).toBe(200)
  })

  it('treats the grace boundary as reuse once it has passed, not before', async () => {
    const u = await signUp()
    await refresh(u.token)
    // REUSE_GRACE - 1, not REUSE_GRACE: the clock can tick a second between the rotation and the check.
    await age(u.token, REUSE_GRACE - 1)
    expect((await refresh(u.token)).status).toBe(200) // just inside: still a second tab
    await age(u.token, 2)
    expect((await refresh(u.token)).status).toBe(401)
    expect(await liveTokens(u.userId)).toBe(0)
  })

  it('gives nothing in the grace when the replacement is no longer live (signed out meanwhile)', async () => {
    const u = await signUp()
    const next = (await refresh(u.token)).refresh!
    await call('/api/auth/logout', next)
    const late = await refresh(u.token)
    expect(late.status).toBe(401)
    expect(late.refresh).toBeNull()
  })
})

describe('POST /api/auth/refresh — refusals that are not theft (SYN-049)', () => {
  it('a signed-out token is refused without signing the other sessions out', async () => {
    const u = await signUp()
    const otherDevice = await login(u.email)
    await call('/api/auth/logout', u.token)
    const r = await refresh(u.token)
    expect(r.status).toBe(401)
    expect((await refresh(otherDevice)).status).toBe(200)
    expect(reported()).toBe(false)
  })

  it('an expired token is refused without signing the other sessions out', async () => {
    const u = await signUp()
    const otherDevice = await login(u.email)
    await env.DB.prepare('UPDATE refresh_tokens SET expires_at = 1 WHERE token_hash = ?').bind(await hashToken(u.token)).run()
    expect((await refresh(u.token)).status).toBe(401)
    expect((await refresh(otherDevice)).status).toBe(200)
  })

  it('a forged token or no cookie is refused and changes nothing', async () => {
    const u = await signUp()
    expect((await refresh('forged-' + u.token)).status).toBe(401)
    expect((await call('/api/auth/refresh')).status).toBe(401)
    expect(await liveTokens(u.userId)).toBe(1)
    expect(reported()).toBe(false)
  })
})
