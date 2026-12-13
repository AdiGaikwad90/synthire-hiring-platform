/**
 * Same-origin forwarder for the cookie-based auth calls.
 *
 * The app (pages.dev) and the API (workers.dev) are different sites, so a
 * cookie the API sets directly is a third-party cookie. Safari blocks those by
 * default: the refresh cookie was never stored and every Safari session ended
 * when the 15-minute access token did (SYN-007). Routed through here, the
 * refresh cookie belongs to the app's own origin.
 *
 * Deliberately narrow — it must never become a general relay to the API:
 *  - only login, signup, refresh, logout and accept-invite are forwarded (POST); anything else is 404.
 *    The one GET, /api/auth/session, is answered here without calling the API (see the end of the file);
 *  - only the refresh cookie crosses, in either direction. An access cookie
 *    (`synthire_token`, which the API no longer sets since SYN-068) is dropped:
 *    the browser authenticates with the Bearer header, and that cookie's name
 *    is what collided with the route gate;
 *  - no caller-supplied header is forwarded except Content-Type.
 *
 * Every forwarded call reaches the API from Cloudflare's address. So that its
 * rate limits still count per user, the forwarder sends the user's IP (the
 * CF-Connecting-IP Cloudflare set on this request — never a header the caller
 * sent) with AUTH_FORWARD_SECRET, a runtime secret of the Pages project that
 * the API also holds; the API trusts the IP only with that key (SYN-098).
 * Without the secret nothing is sent and all forwarded calls share one bucket.
 * Only the calls that set the refresh cookie come through here; /api/auth/me
 * and everything else go straight to the API.
 */
import { reportServerError } from '@/lib/report-server'

export const runtime = 'edge'

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787'
// accept-invite signs a new user in like signup does, so its refresh cookie comes back through here too (SYN-003).
const FORWARDED = new Set(['login', 'signup', 'refresh', 'logout', 'accept-invite'])
const REFRESH_COOKIE = 'synthire_refresh'

const refusal = (error: string, status: number) =>
  Response.json({ success: false, data: null, error, timestamp: new Date().toISOString() }, { status })

export async function POST(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params
  if (path.length !== 1 || !FORWARDED.has(path[0])) return refusal('Not found', 404)

  const headers = new Headers()
  const contentType = request.headers.get('content-type')
  if (contentType) headers.set('Content-Type', contentType)
  const refresh = (request.headers.get('cookie') ?? '').match(/(?:^|;\s*)synthire_refresh=([^;]+)/)
  if (refresh) headers.set('Cookie', `${REFRESH_COOKIE}=${refresh[1]}`)
  // The user's IP for the API's rate limits, with the key that makes it count (SYN-098).
  // On Pages, next-on-pages backs process.env with the request's env, so this is the Pages secret.
  const secret = process.env.AUTH_FORWARD_SECRET
  const ip = request.headers.get('cf-connecting-ip')
  if (secret && ip) {
    headers.set('X-Synthire-Client-IP', ip)
    headers.set('X-Synthire-Forwarder-Key', secret)
  }

  let upstream: Response
  try {
    upstream = await fetch(`${API_URL}/api/auth/${path[0]}`, {
      method: 'POST',
      headers,
      body: (await request.text()) || undefined,
      redirect: 'manual',
    })
  } catch (err) {
    // Only this handler sees it when Cloudflare cannot reach the API (SYN-095).
    void reportServerError(err, { where: 'auth-forwarder', path: `/api/auth/${path[0]}` })
    // 502, never 401: an unreachable API must not read as an expired session.
    return refusal('Sign-in service unavailable. Try again.', 502)
  }

  const out = new Headers({
    'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    'Cache-Control': 'no-store',
  })
  const retryAfter = upstream.headers.get('retry-after')
  if (retryAfter) out.set('Retry-After', retryAfter)
  for (const cookie of upstream.headers.getSetCookie()) {
    // First-party now, so Lax is enough — and it stops another site's page from
    // triggering a refresh or a logout with the user's cookie.
    if (cookie.startsWith(`${REFRESH_COOKIE}=`)) out.append('Set-Cookie', cookie.replace(/SameSite=None/i, 'SameSite=Lax'))
  }
  return new Response(upstream.body, { status: upstream.status, headers: out })
}

/**
 * GET /api/auth/session — "could a session be resumed?" Answered here, without
 * calling the API: only this origin can see the HttpOnly refresh cookie. A
 * visitor with none is not asked "who are you?" at all, so a public page no
 * longer loads with two 401s in its console (SYN-031). It says only yes or no:
 * the cookie's value never leaves, and a "yes" proves nothing — the API still
 * decides when the session is used.
 */
export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params
  if (path.length !== 1 || path[0] !== 'session') return refusal('Not found', 404)
  const session = /(?:^|;\s*)synthire_refresh=[^;\s]/.test(request.headers.get('cookie') ?? '')
  return Response.json({ session }, { headers: { 'Cache-Control': 'no-store' } })
}
