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

function clientIp(c: Context): string {
  return c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0].trim() ?? 'unknown'
}

/**
 * Sign-ups per IP (SYN-050), through its own binding, SIGNUP_RATE_LIMITER.
 * Each sign-up creates a company, a user and email preferences, so the
 * request limit (300 a minute) let a script create accounts in bulk. Put it
 * before the validator, so malformed attempts count too.
 *
 * ponytail: sign-ups from the app come through the frontend's auth forwarder
 * and reach the API from Cloudflare's address, so they share one bucket per
 * colo; the limit is set for that (10 a minute). A caller of the API itself is
 * limited per IP. A per-user key needs the forwarder to pass the client IP
 * with a shared secret.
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
