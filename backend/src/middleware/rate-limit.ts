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

// Endpoints the frontend polls on a short interval. ResumeBatchModal opens one
// 2s poller PER FILE (a batch can be any size), and JDUploadModal polls
// parse status the same way, so these would trip any sane limit on their own.
const POLLING_EXEMPT: RegExp[] = [
  /^\/api\/candidates\/[^/]+$/, // GET candidate processing_status
  /^\/api\/jobs\/parse-jd\/[^/]+$/, // GET JD parse status
]

const ALWAYS_EXEMPT = new Set(['/api/email/resend-callback', '/health'])

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
// ponytail: a shape check, not a full RFC 4291 parser — enough to refuse junk as a bucket key.
const IPV6 = /^(?=.*:)(?!.*:::)[0-9a-fA-F:]{2,39}$|^(?=.*:)(?!.*:::)[0-9a-fA-F:]{2,29}:(\d{1,3}\.){3}\d{1,3}$/

/** Whether two strings are equal, in time that does not depend on where they differ. */
function sameSecret(given: string, secret: string): boolean {
  const enc = new TextEncoder()
  const a = enc.encode(given), b = enc.encode(secret)
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b)
}

/**
 * The caller's IP, for the rate limits. Sign-in, sign-up, refresh, logout and
 * accept-invite come through the frontend's auth forwarder, from Cloudflare's
 * address — every user in one bucket per colo (SYN-098). The forwarder sends
 * the user's IP in X-Synthire-Client-IP with AUTH_FORWARD_SECRET in
 * X-Synthire-Forwarder-Key; that IP is used only when the key matches and the
 * value is one IP address. Anyone else's header is ignored.
 */
function clientIp(c: Context<{ Bindings: Env }>): string {
  const own = c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0].trim() ?? 'unknown'
  const secret = c.env.AUTH_FORWARD_SECRET
  const forwarded = c.req.header('X-Synthire-Client-IP')
  const key = c.req.header('X-Synthire-Forwarder-Key')
  if (!secret || !forwarded || !key || !sameSecret(key, secret)) return own
  return IPV4.test(forwarded) || IPV6.test(forwarded) ? forwarded : own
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
