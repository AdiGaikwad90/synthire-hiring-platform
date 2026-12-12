import { describe, it, expect } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import type { Env } from '../../../src/types/bindings'
import { testId } from '../../setup/factories'

/**
 * SYN-050 — every sign-up creates a company, a user and email preferences, and
 * sign-up was limited only by the general 300-requests-a-minute limit, so a
 * script could create accounts in bulk. It now has its own per-IP limit through
 * a second native [[ratelimits]] binding (SIGNUP_RATE_LIMITER), checked before
 * the body is read. The binding has no local simulator, so these tests pass a
 * stub that records each key and answers as told.
 */
function limiter(allow: boolean) {
  const keys: string[] = []
  return { keys, binding: { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: allow } } } }
}

async function post(path: string, body: unknown, over: Partial<Env> = {}, ip = '203.0.113.7') {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method: 'POST',
      // A caller-supplied X-Forwarded-For must not change the key: Cloudflare sets CF-Connecting-IP.
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, 'X-Forwarded-For': '198.51.100.99' },
      body: JSON.stringify(body),
    }),
    { ...env, RATE_LIMIT_ENABLED: 'true', ...over } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

const signup = () => ({ email: `${testId('su')}@synthire.test`.toLowerCase(), password: 'correct-horse-9', name: 'Sign Up', company_name: 'Limit Co' })
const companies = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM companies').first<{ n: number }>())!.n

describe('POST /api/auth/signup — its own rate limit (SYN-050)', () => {
  it('happy path: under the limit the account is created, and the limit is keyed on the caller\'s IP', async () => {
    const l = limiter(true)
    const res = await post('/api/auth/signup', signup(), { SIGNUP_RATE_LIMITER: l.binding as never })
    expect(res.status).toBe(201)
    expect(l.keys).toEqual(['203.0.113.7'])
  })

  it('error contract: over the limit it answers 429 with Retry-After, and creates nothing', async () => {
    const before = await companies()
    const res = await post('/api/auth/signup', signup(), { SIGNUP_RATE_LIMITER: limiter(false).binding as never })
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    const body = await res.json() as { success: boolean; error: string }
    expect(body.success).toBe(false)
    expect(body.error).toMatch(/too many sign-ups/i)
    expect(await companies()).toBe(before)
  })

  it('invalid input: a malformed body counts against the limit too (checked before validation)', async () => {
    const l = limiter(false)
    const res = await post('/api/auth/signup', { email: 'not-an-email' }, { SIGNUP_RATE_LIMITER: l.binding as never })
    expect(res.status).toBe(429)
    expect(l.keys).toHaveLength(1)
  })

  it('positive variant: the switch RATE_LIMIT_ENABLED="false" turns it off, like the request limit', async () => {
    const l = limiter(false)
    const res = await post('/api/auth/signup', signup(), { RATE_LIMIT_ENABLED: 'false', SIGNUP_RATE_LIMITER: l.binding as never })
    expect(res.status).toBe(201)
    expect(l.keys).toHaveLength(0)
  })

  it('positive variant: without the binding (an old config) sign-up still works', async () => {
    const res = await post('/api/auth/signup', signup(), { SIGNUP_RATE_LIMITER: undefined })
    expect(res.status).toBe(201)
  })

  it('scope: sign-in is not counted against the sign-up limit', async () => {
    const l = limiter(false)
    const res = await post('/api/auth/login', { email: 'nobody@synthire.test', password: 'wrong-password' }, { SIGNUP_RATE_LIMITER: l.binding as never })
    expect(res.status).not.toBe(429)
    expect(l.keys).toHaveLength(0)
  })
})
