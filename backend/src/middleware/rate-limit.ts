import { createMiddleware } from 'hono/factory'
import type { Context } from 'hono'
import type { Env } from '../types/bindings'
import { AppError } from '../types/api'
import { isGuardrailEnabled } from '../utils/env'

/**
 * Per-IP rate limiting via Cloudflare's native [[ratelimits]] binding.
 *
 * Deliberately NOT KV-backed: a KV counter costs one write per request, and
 * the KV free tier allows only 1,000 writes/day — the limiter would exhaust
 * the account's whole KV budget in 1,000 requests. The native binding keeps
 * counters in the local colo with async replication and bills nothing.
 *
 * Trade-off: counters are per-colo, so the effective global limit is looser
 * than the configured number. That is fine for abuse control, which is what
 * this is for. It is not a billing quota — see middleware/quota.ts for those.
 */

// Endpoints the frontend polls, every 2 seconds at the fastest, exempt so that following an
// upload cannot use up the address's request limit. The candidate page follows
// one candidate; the upload dialog follows its whole batch with one request
// (SYN-139 — it used to open one poller PER FILE); JDUploadModal follows a parse.
const POLLING_EXEMPT: RegExp[] = [
  /^\/api\/candidates\/[^/]+$/, // GET /:id (one candidate) and GET /processing (a batch of uploads)
  /^\/api\/jobs\/parse-jd\/[^/]+$/, // GET JD parse status
]

const ALWAYS_EXEMPT = new Set(['/api/email/resend-callback', '/health'])

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
const HEX_GROUP = /^[0-9a-fA-F]{1,4}$/

/** The 8 groups of an IPv6 address (`::` and an IPv4 tail expanded), or null if it is not one. */
function ipv6Groups(ip: string): number[] | null {
  if (ip.length > 45) return null // the longest spelling
  let text = ip
  let tail: number[] = []
  const v4 = /^(.*:)([^:]*\.[^:]*)$/.exec(ip)
  if (v4) {
    if (!IPV4.test(v4[2])) return null
    const [a, b, c, d] = v4[2].split('.').map(Number)
    tail = [(a << 8) | b, (c << 8) | d]
    text = v4[1].endsWith('::') ? v4[1] : v4[1].slice(0, -1)
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const groups = (part: string) => (part === '' ? [] : part.split(':').map((g) => (HEX_GROUP.test(g) ? parseInt(g, 16) : NaN)))
  const head = groups(halves[0])
  const rest = halves.length === 2 ? groups(halves[1]) : []
  if ([...head, ...rest].some(Number.isNaN)) return null
  const given = head.length + rest.length + tail.length
  if (halves.length === 1) return given === 8 ? [...head, ...tail] : null
  return given <= 7 ? [...head, ...Array<number>(8 - given).fill(0), ...rest, ...tail] : null // '::' is at least one group
}

/**
 * The rate-limit bucket of an IP address, or null if `ip` is not one. IPv4 is
 * keyed on the address. IPv6 is keyed on its /64 — the first 4 of 8 groups —
 * because a home or phone connection gets a whole /64, and a caller could
 * otherwise change address on every try (SYN-105). An IPv4-mapped address
 * (::ffff:a.b.c.d) is an IPv4 user; an address in ::/64 (loopback,
 * IPv4-compatible) is keyed whole, since that /64 is nobody's block.
 */
export function bucketKey(ip: string): string | null {
  if (IPV4.test(ip)) return ip
  const g = ipv6Groups(ip)
  if (!g) return null
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`
  const hex = g.map((x) => x.toString(16))
  return g.slice(0, 4).every((x) => x === 0) ? hex.join(':') : `${hex.slice(0, 4).join(':')}::/64`
}

/** Whether two strings are equal, in time that does not depend on where they differ. */
function sameSecret(given: string, secret: string): boolean {
  const enc = new TextEncoder()
  const a = enc.encode(given), b = enc.encode(secret)
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b)
}

/**
 * The caller's rate-limit bucket (`bucketKey()`: IPv4 address, IPv6 /64).
 * Sign-in, sign-up, refresh, logout and accept-invite come through the
 * frontend's auth forwarder, from Cloudflare's address — every user in one
 * bucket per colo (SYN-098). The forwarder sends the user's IP in
 * X-Synthire-Client-IP with AUTH_FORWARD_SECRET in X-Synthire-Forwarder-Key;
 * that IP is used only when the key matches and the value is one IP address.
 * Anyone else's header is ignored. A caller's own address that cannot be read
 * is used as it is.
 */
function clientIp(c: Context<{ Bindings: Env }>): string {
  const raw = c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0].trim() ?? 'unknown'
  const own = bucketKey(raw) ?? raw
  const secret = c.env.AUTH_FORWARD_SECRET
  const forwarded = c.req.header('X-Synthire-Client-IP')
  const key = c.req.header('X-Synthire-Forwarder-Key')
  if (!secret || !forwarded || !key || !sameSecret(key, secret)) return own
  return bucketKey(forwarded) ?? own
}

/**
 * Sign-ups per IP (SYN-050), through its own binding, SIGNUP_RATE_LIMITER.
 * Each sign-up creates a company, a user and email preferences, so the
 * request limit (300 a minute) let a script create accounts in bulk. Put it
 * before the validator, so malformed attempts count too.
 *
 * Sign-ups from the app come through the frontend's auth forwarder; with
 * AUTH_FORWARD_SECRET set on both sides they are keyed on the user's IP too
 * (SYN-098, `clientIp()`).
 */
export const signupRateLimit = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  if (!isGuardrailEnabled(c.env.RATE_LIMIT_ENABLED)) return next()
  if (!c.env.SIGNUP_RATE_LIMITER) {
    console.warn('[rate-limit] SIGNUP_RATE_LIMITER binding missing — the sign-up limit is OFF')
    return next()
  }
  const { success } = await c.env.SIGNUP_RATE_LIMITER.limit({ key: clientIp(c) })
  if (!success) {
    c.header('Retry-After', '60') // the SIGNUP_RATE_LIMITER period in wrangler.toml
    throw new AppError('Too many sign-ups from this network. Try again in a minute.', 429)
  }
  await next()
})

export const rateLimitMiddleware = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const path = new URL(c.req.url).pathname

  if (ALWAYS_EXEMPT.has(path)) return next()

  if (c.req.method === 'GET' && POLLING_EXEMPT.some((re) => re.test(path))) {
    return next()
  }

  if (!isGuardrailEnabled(c.env.RATE_LIMIT_ENABLED)) return next()

  // Binding absent (older wrangler.toml, or a test env) — do not hard-fail the
  // API over a missing guardrail, but make the gap visible in logs.
  if (!c.env.RATE_LIMITER) {
    console.warn('[rate-limit] RATE_LIMITER binding missing — rate limiting is OFF')
    return next()
  }

  const { success } = await c.env.RATE_LIMITER.limit({ key: clientIp(c) })

  if (!success) {
    c.header('Retry-After', c.env.RATE_LIMIT_WINDOW_SECONDS ?? '60')
    throw new AppError('Rate limit exceeded', 429)
  }

  await next()
})
