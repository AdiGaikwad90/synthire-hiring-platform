import { describe, it, expect } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import type { Env } from '../../../src/types/bindings'
import { testId } from '../../setup/factories'

/**
 * SYN-098. Sign-in, sign-up, refresh, logout and accept-invite reach the API
 * through the app's own forwarder, from Cloudflare's address — so every user
 * shared one rate-limit bucket per colo, and one caller could block sign-in or
 * sign-up for all of them. The forwarder now sends the user's IP with a secret
 * only it and the API know (AUTH_FORWARD_SECRET); the API keys both limits on
 * that IP only when the secret matches. Anyone else's IP header is ignored.
 * The bindings have no local simulator: stubs record each key they are asked.
 */
const SECRET = 'test-forward-secret-0123456789abcdef'
const EDGE = '203.0.113.7' // CF-Connecting-IP of the call: the forwarder's Cloudflare address

function limiter() {
  const keys: string[] = []
  return { keys, binding: { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: true } } } as never }
}

// `valid: false` sends an empty body: both limiters run before the validator, so the keys are the
// same, and the sign-up's password hash (bcrypt, the slow part) is skipped in the loops below.
async function signupVia(headers: Record<string, string>, over: Partial<Env> = {}, valid = true) {
  const requests = limiter(), signups = limiter()
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request('https://test.local/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': EDGE, ...headers },
      body: valid ? JSON.stringify({ email: `${testId('fw')}@synthire.test`.toLowerCase(), password: 'correct-horse-9', name: 'Fw', company_name: 'Fw Co' }) : '{}',
    }),
    { ...env, RATE_LIMIT_ENABLED: 'true', AUTH_FORWARD_SECRET: SECRET, RATE_LIMITER: requests.binding, SIGNUP_RATE_LIMITER: signups.binding, ...over } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return { status: res.status, requests: requests.keys, signups: signups.keys }
}
const forwarded = (ip: string, key = SECRET) => ({ 'X-Synthire-Client-IP': ip, 'X-Synthire-Forwarder-Key': key })

describe('the forwarded client IP — happy path (SYN-098)', () => {
  it("keys the request limit and the sign-up limit on the user's IP when the forwarder's key matches", async () => {
    const r = await signupVia(forwarded('198.51.100.20'))
    expect(r.status).toBe(201)
    expect(r.requests).toEqual(['198.51.100.20'])
    expect(r.signups).toEqual(['198.51.100.20'])
  })

  it('positive variant: two users behind the forwarder get two buckets, not one', async () => {
    const a = await signupVia(forwarded('198.51.100.21'))
    const b = await signupVia(forwarded('198.51.100.22'))
    expect([a.signups[0], b.signups[0]]).toEqual(['198.51.100.21', '198.51.100.22'])
  })

  it('positive variant: an IPv6 address is taken too, keyed on its /64 (SYN-105)', async () => {
    expect((await signupVia(forwarded('2001:db8::1'))).signups).toEqual(['2001:db8:0:0::/64'])
    expect((await signupVia(forwarded('::ffff:192.0.2.1'))).signups).toEqual(['192.0.2.1'])
  })
})

/**
 * SYN-105. One home or phone connection has a whole /64 of IPv6 addresses. A
 * limit keyed on the full address let a caller change address on every try,
 * so both limits now key IPv6 on its /64 — the forwarded address and a direct
 * caller's own. This stub counts like the real binding: 10 per key.
 */
function countingLimiter(max = 10) {
  const counts = new Map<string, number>()
  return { limit: async ({ key }: { key: string }) => { counts.set(key, (counts.get(key) ?? 0) + 1); return { success: counts.get(key)! <= max } } } as never
}

describe('IPv6 callers are limited per /64 (SYN-105)', () => {
  it('through the forwarder: 11 sign-ups from 11 addresses of one /64 — the 11th is refused', async () => {
    const signups = countingLimiter()
    const statuses: number[] = []
    for (let i = 1; i <= 11; i++) statuses.push((await signupVia(forwarded(`2001:db8:a:b::${i.toString(16)}`), { SIGNUP_RATE_LIMITER: signups }, false)).status)
    expect(statuses.slice(0, 10).every((s) => s !== 429)).toBe(true)
    expect(statuses[10]).toBe(429)
  })

  it('a direct caller: its own IPv6 address is keyed on its /64 too', async () => {
    const r = await signupVia({ 'CF-Connecting-IP': '2001:db8:c:d:1:2:3:4' })
    expect(r.requests).toEqual(['2001:db8:c:d::/64'])
    expect(r.signups).toEqual(['2001:db8:c:d::/64'])
  })

  it('positive variant: another /64 is another bucket', async () => {
    const signups = countingLimiter(1)
    expect((await signupVia(forwarded('2001:db8:a:b::1'), { SIGNUP_RATE_LIMITER: signups })).status).toBe(201)
    expect((await signupVia(forwarded('2001:db8:a:c::1'), { SIGNUP_RATE_LIMITER: signups })).status).toBe(201)
    expect((await signupVia(forwarded('2001:db8:a:b::2'), { SIGNUP_RATE_LIMITER: signups })).status).toBe(429)
  })

  it('boundary: a direct caller whose address cannot be read keeps it as the key, as before', async () => {
    expect((await signupVia({ 'CF-Connecting-IP': 'garbage' })).signups).toEqual(['garbage'])
  })
})

describe('the forwarded client IP — hostile and invalid input (SYN-098)', () => {
  it("hostile: an IP header with a wrong key is ignored — the caller's own address is used", async () => {
    for (const key of ['wrong', SECRET.slice(0, -1), `${SECRET}x`, SECRET.toUpperCase(), `${SECRET.slice(0, 8)} ${SECRET.slice(8)}`]) {
      const r = await signupVia(forwarded('198.51.100.30', key), {}, false)
      expect(r.signups, `key "${key}"`).toEqual([EDGE])
      expect(r.requests, `key "${key}"`).toEqual([EDGE])
    }
  })

  it('hostile: an IP header without a key is ignored', async () => {
    expect((await signupVia({ 'X-Synthire-Client-IP': '198.51.100.31' })).signups).toEqual([EDGE])
  })

  it('invalid input: a value that is not one IP address is ignored, even with the right key', async () => {
    for (const ip of ['not-an-ip', '', ' ', '198.51.100.1, 10.0.0.1', '256.1.1.1', '1.2.3', '1.2.3.4.5', '01.2.3.4', 'a'.repeat(1000), '2001:db8::zz', ':::', '1.2.3.4/32', '1:2', '12345::', '1:2:3:4:5:6:7:8:9', '::ffff:999.1.1.1']) {
      // Leading and trailing spaces are not tested: Headers trims them (Fetch spec) before anyone reads the value.
      expect((await signupVia(forwarded(ip), {}, false)).signups, `ip "${ip}"`).toEqual([EDGE])
    }
  })
})

describe('the forwarded client IP — empty and switched off (SYN-098)', () => {
  it('empty: without AUTH_FORWARD_SECRET on the API, the header is ignored (an empty key never matches)', async () => {
    expect((await signupVia(forwarded('198.51.100.40', ''), { AUTH_FORWARD_SECRET: '' })).signups).toEqual([EDGE])
    expect((await signupVia(forwarded('198.51.100.41', 'anything'), { AUTH_FORWARD_SECRET: undefined })).signups).toEqual([EDGE])
  })

  it('boundary: a direct call with no forwarder headers is keyed on its own address, as before', async () => {
    const r = await signupVia({})
    expect(r.requests).toEqual([EDGE])
    expect(r.signups).toEqual([EDGE])
  })
})
