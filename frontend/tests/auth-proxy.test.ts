import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { POST, GET } from '@/app/api/auth/[...path]/route'
import { reportServerError } from '@/lib/report-server'

vi.mock('@/lib/report-server', () => ({ reportServerError: vi.fn(async () => {}) }))

/**
 * SYN-007. The frontend (pages.dev) and the API (workers.dev) are different
 * sites, so the API's refresh cookie was a third-party cookie. Safari blocks
 * those by default: the cookie was never stored, the session could not be
 * renewed, and Safari users were signed out 15 minutes after login.
 *
 * The four cookie-based auth calls now go to the frontend's own origin, and
 * this handler forwards them to the API — which makes the refresh cookie
 * first-party. It forwards exactly those four calls and exactly that cookie.
 */

const API = 'http://localhost:8787'
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(reportServerError).mockClear() })

const call = (segments: string[], init: RequestInit = {}) =>
  POST(new Request(`https://app.test/api/auth/${segments.join('/')}`, { method: 'POST', ...init }), {
    params: Promise.resolve({ path: segments }),
  })

const upstream = (body: unknown, status = 200, setCookies: string[] = []) => {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  for (const c of setCookies) headers.append('Set-Cookie', c)
  return new Response(JSON.stringify(body), { status, headers })
}
const sent = () => fetchMock.mock.calls[0] as [string, RequestInit]
const sentHeaders = () => new Headers(sent()[1].headers)

describe('auth proxy — happy path', () => {
  it('forwards a login to the API and returns its answer', async () => {
    fetchMock.mockResolvedValueOnce(upstream({ success: true, data: { token: 't' } }))
    const res = await call(['login'], {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.co', password: 'pw' }),
    })
    expect(sent()[0]).toBe(`${API}/api/auth/login`)
    expect(sent()[1].method).toBe('POST')
    expect(sent()[1].body).toBe(JSON.stringify({ email: 'a@b.co', password: 'pw' }))
    expect(sentHeaders().get('content-type')).toBe('application/json')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, data: { token: 't' } })
  })
})

describe('auth proxy — accepting an invitation (SYN-003)', () => {
  // It signs the new user in, so its refresh cookie must be first-party too.
  it('forwards accept-invite and hands back the refresh cookie as first-party', async () => {
    fetchMock.mockResolvedValueOnce(upstream({ success: true, data: { token: 't' } }, 201,
      ['synthire_refresh=r1; Path=/; HttpOnly; SameSite=None; Secure', 'synthire_token=a1; Path=/; HttpOnly']))
    const res = await call(['accept-invite'], {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'tok', name: 'Dana', password: 'correct horse' }),
    })
    expect(sent()[0]).toBe(`${API}/api/auth/accept-invite`)
    expect(res.status).toBe(201)
    const cookies = res.headers.getSetCookie()
    expect(cookies).toHaveLength(1)
    expect(cookies[0]).toMatch(/^synthire_refresh=r1/)
    expect(cookies[0]).toMatch(/SameSite=Lax/)
  })

  it('still refuses the read-only invitation lookup and anything near it', async () => {
    for (const segments of [['invitations'], ['invitations', 'tok'], ['accept-invite', 'x'], ['ACCEPT-INVITE'], ['accept_invite']]) {
      expect((await call(segments)).status, segments.join('/')).toBe(404)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('auth proxy — positive variants', () => {
  it.each([['login'], ['signup'], ['refresh'], ['logout']])('forwards %s', async (name) => {
    fetchMock.mockResolvedValueOnce(upstream({ success: true }))
    expect((await call([name])).status).toBe(200)
    expect(sent()[0]).toBe(`${API}/api/auth/${name}`)
  })

  it('sends the refresh cookie on to the API, and nothing else from the cookie jar', async () => {
    fetchMock.mockResolvedValueOnce(upstream({ success: true }))
    await call(['refresh'], { headers: { Cookie: 'theme=dark; synthire_refresh=r-123; synthire_session=recruiter' } })
    expect(sentHeaders().get('cookie')).toBe('synthire_refresh=r-123')
  })

  it('sends no Cookie header when there is no refresh cookie', async () => {
    fetchMock.mockResolvedValueOnce(upstream({ success: false }, 401))
    await call(['refresh'], { headers: { Cookie: 'theme=dark' } })
    expect(sentHeaders().has('cookie')).toBe(false)
  })

  it('hands the refresh cookie back as a first-party Lax cookie, and drops the access cookie', async () => {
    fetchMock.mockResolvedValueOnce(upstream({ success: true }, 200, [
      'synthire_token=jwt; HttpOnly; SameSite=None; Secure; Path=/; Max-Age=900',
      'synthire_refresh=r-456; HttpOnly; SameSite=None; Secure; Path=/api/auth; Max-Age=2592000',
    ]))
    const res = await call(['login'])
    // The access cookie is what collided with the gate cookie; the browser authenticates with the header.
    expect(res.headers.getSetCookie()).toEqual([
      'synthire_refresh=r-456; HttpOnly; SameSite=Lax; Secure; Path=/api/auth; Max-Age=2592000',
    ])
  })

  it('passes the cookie-clearing header through on logout', async () => {
    fetchMock.mockResolvedValueOnce(upstream({ success: true }, 200, [
      'synthire_refresh=; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=0',
    ]))
    const res = await call(['logout'])
    expect(res.headers.getSetCookie()).toEqual(['synthire_refresh=; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=0'])
  })
})

describe('auth proxy — error contract', () => {
  it('passes an API refusal through unchanged, so the client can tell 401 from 429', async () => {
    for (const status of [401, 422, 429, 500]) {
      fetchMock.mockResolvedValueOnce(upstream({ success: false, error: 'nope' }, status))
      const res = await call(['login'])
      expect(res.status, String(status)).toBe(status)
      expect(await res.json()).toEqual({ success: false, error: 'nope' })
    }
  })

  // 502, not 401: an unreachable API must not look like an expired session.
  it('answers 502 in the API envelope when the API cannot be reached', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    const res = await call(['refresh'])
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ success: false, data: null, error: expect.stringMatching(/unavailable/i) })
  })

  // SYN-095: when Cloudflare cannot reach the API, only this handler knows.
  it('reports an unreachable API to Sentry, with the call but not the body', async () => {
    const err = new Error('connect ECONNREFUSED')
    fetchMock.mockRejectedValueOnce(err)
    await call(['login'], { body: JSON.stringify({ email: 'a@b.co', password: 'pw' }) })
    expect(reportServerError).toHaveBeenCalledTimes(1)
    expect(reportServerError).toHaveBeenCalledWith(err, { where: 'auth-forwarder', path: '/api/auth/login' })
    expect(JSON.stringify(vi.mocked(reportServerError).mock.calls)).not.toContain('pw')
  })

  it('reports nothing for an answer from the API, whatever its status', async () => {
    fetchMock.mockResolvedValueOnce(upstream({ success: false, error: 'nope' }, 500))
    await call(['login'])
    expect(reportServerError).not.toHaveBeenCalled()
  })

  it('reports a request body that cannot be read, and still answers 502', async () => {
    const err = new Error('body stream already read')
    const request = new Request('https://app.test/api/auth/login', { method: 'POST' })
    vi.spyOn(request, 'text').mockRejectedValueOnce(err)
    const res = await POST(request, { params: Promise.resolve({ path: ['login'] }) })
    expect(res.status).toBe(502)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(reportServerError).toHaveBeenCalledWith(err, { where: 'auth-forwarder', path: '/api/auth/login' })
  })
})

describe('auth proxy — anything else is refused without calling the API', () => {
  // Hostile cases included: this must never become an open relay to the API.
  it.each([
    [['me']], [['users']], [[]], [['login', 'extra']], [['..', 'jobs']], [['LOGIN']], [['login?x=1']], [['refresh ']],
    [['https:', '', 'evil.io']],
  ] as [string[]][])('%j → 404', async (segments) => {
    const res = await call(segments)
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ success: false, data: null })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not forward caller-supplied headers that could impersonate another client', async () => {
    fetchMock.mockResolvedValueOnce(upstream({ success: true }))
    await call(['login'], { headers: { 'X-Forwarded-For': '1.2.3.4', 'CF-Connecting-IP': '1.2.3.4', Host: 'evil.io', Authorization: 'Bearer x' } })
    const h = sentHeaders()
    expect([...h.keys()].sort()).toEqual([])
  })
})

/**
 * SYN-098. Every forwarded call reached the API from Cloudflare's address, so
 * all users shared one rate-limit bucket there and one caller could block
 * sign-in or sign-up for everyone. The forwarder now sends the user's IP (its
 * own CF-Connecting-IP, set by Cloudflare) with AUTH_FORWARD_SECRET; the API
 * trusts the IP only with that key. The secret is a runtime value of the Pages
 * project, never a NEXT_PUBLIC_ one.
 */
describe('auth proxy — the client IP for the API\'s rate limits (SYN-098)', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('happy path: sends the IP Cloudflare saw and the shared key', async () => {
    vi.stubEnv('AUTH_FORWARD_SECRET', 'k-123')
    fetchMock.mockResolvedValueOnce(upstream({ success: true }))
    await call(['login'], { headers: { 'CF-Connecting-IP': '198.51.100.7' } })
    expect(sentHeaders().get('x-synthire-client-ip')).toBe('198.51.100.7')
    expect(sentHeaders().get('x-synthire-forwarder-key')).toBe('k-123')
  })

  it('positive variant: an IPv6 address on sign-up is passed as it is', async () => {
    vi.stubEnv('AUTH_FORWARD_SECRET', 'k-123')
    fetchMock.mockResolvedValueOnce(upstream({ success: true }))
    await call(['signup'], { headers: { 'CF-Connecting-IP': '2001:db8::7' } })
    expect(sentHeaders().get('x-synthire-client-ip')).toBe('2001:db8::7')
  })

  it("hostile: the caller's own X-Synthire-* headers never pass — the IP is Cloudflare's", async () => {
    vi.stubEnv('AUTH_FORWARD_SECRET', 'k-123')
    fetchMock.mockResolvedValueOnce(upstream({ success: true }))
    await call(['login'], { headers: { 'CF-Connecting-IP': '198.51.100.8', 'X-Synthire-Client-IP': '10.9.9.9', 'X-Synthire-Forwarder-Key': 'guess' } })
    expect(sentHeaders().get('x-synthire-client-ip')).toBe('198.51.100.8')
    expect(sentHeaders().get('x-synthire-forwarder-key')).toBe('k-123')
  })

  it('empty: without the secret, neither header is sent — not even the caller\'s', async () => {
    vi.stubEnv('AUTH_FORWARD_SECRET', '')
    fetchMock.mockResolvedValueOnce(upstream({ success: true }))
    await call(['login'], { headers: { 'CF-Connecting-IP': '198.51.100.9', 'X-Synthire-Client-IP': '10.9.9.9', 'X-Synthire-Forwarder-Key': 'guess' } })
    expect(sentHeaders().has('x-synthire-client-ip')).toBe(false)
    expect(sentHeaders().has('x-synthire-forwarder-key')).toBe(false)
  })

  it('boundary: no CF-Connecting-IP (next dev) — nothing is sent, not the key alone', async () => {
    vi.stubEnv('AUTH_FORWARD_SECRET', 'k-123')
    fetchMock.mockResolvedValueOnce(upstream({ success: true }))
    await call(['refresh'])
    expect(sentHeaders().has('x-synthire-client-ip')).toBe(false)
    expect(sentHeaders().has('x-synthire-forwarder-key')).toBe(false)
  })
})

/**
 * SYN-031. Every public page asked the API "who am I?" on load, and for a
 * visitor with no session the answer — 401, then the refresh's 401 — was two
 * errors in the console of the sign-in page. Only this handler can see the
 * HttpOnly refresh cookie, so it answers one question without calling the API:
 * is there a session that could be resumed at all?
 */
describe('auth proxy — GET /api/auth/session', () => {
  const ask = (segments: string[], cookie?: string) =>
    GET(new Request(`https://app.test/api/auth/${segments.join('/')}`, { headers: cookie ? { cookie } : {} }), {
      params: Promise.resolve({ path: segments }),
    })

  it('happy path: says yes when the browser holds a refresh cookie', async () => {
    const res = await ask(['session'], 'synthire_refresh=abc123')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ session: true })
  })

  it('positive variant: finds the cookie among others', async () => {
    const res = await ask(['session'], 'theme=dark; synthire_refresh=abc123; synthire_session=recruiter')
    expect(await res.json()).toEqual({ session: true })
  })

  it('empty: says no — with 200, not 401 — when there is none', async () => {
    const res = await ask(['session'])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ session: false })
  })

  it('boundaries: an empty cookie value, or a cookie that only looks like it, is no session', async () => {
    for (const cookie of ['synthire_refresh=', 'xsynthire_refresh=abc', 'synthire_refresh_old=abc', 'synthire_session=recruiter']) {
      expect(await (await ask(['session'], cookie)).json(), cookie).toEqual({ session: false })
    }
  })

  it('never calls the API, never echoes the cookie, and is never cached', async () => {
    const res = await ask(['session'], 'synthire_refresh=secret-value')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(JSON.stringify(await res.json())).not.toContain('secret-value')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Set-Cookie')).toBeNull()
    // Hostile: another site must not be able to read whether a visitor has a session.
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  // Hostile: GET must not become a way to read anything else.
  it.each([[['me']], [['login']], [['refresh']], [[]], [['session', 'extra']], [['SESSION']], [['..', 'session']]] as [string[]][])(
    'error contract: %j → 404, without calling the API', async (segments) => {
      const res = await ask(segments, 'synthire_refresh=abc')
      expect(res.status).toBe(404)
      expect(fetchMock).not.toHaveBeenCalled()
    })
})

