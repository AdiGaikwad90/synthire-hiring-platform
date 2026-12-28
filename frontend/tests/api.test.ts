/**
 * @vitest-environment happy-dom
 *
 * apiFetch's 401 handling is the highest-consequence logic in the frontend: it
 * decides when a user gets silently logged out. A DOM environment is used
 * because the code reads localStorage and assigns window.location — this is
 * still logic testing, not component rendering (TESTING.md tier D).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { apiFetch, apiFetchBlob, apiUpload, authApi, candidatesApi, ApiError, apiErrorMessage, aiFailure, sessionEnded, isForbidden, REFRESH_UNAVAILABLE } from '@/lib/api'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setToken, getToken } from '@/lib/auth'

const ok = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: true, data, error: null }), { status })

const fail = (status: number, error = 'nope') =>
  new Response(JSON.stringify({ success: false, data: null, error }), { status })

let fetchMock: ReturnType<typeof vi.fn>
let redirectedTo: string | null

/** happy-dom would attempt a real navigation on assignment; capture instead. */
function setPathname(pathname: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      pathname,
      get href() {
        return `http://localhost${pathname}`
      },
      set href(v: string) {
        redirectedTo = v
      },
    },
  })
}

// Each test starts a minute after the one before it: lib/api.ts remembers a
// refresh that just failed for a few seconds (SYN-048), and a test must not
// inherit that from its neighbour. Only the clock is faked — timers stay real.
let minute = 0

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(Date.UTC(2030, 0, 1) + ++minute * 60_000))
  localStorage.clear()
  redirectedTo = null

  // happy-dom would attempt a real navigation on assignment; capture instead.
  setPathname('/dashboard')

  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const refreshCalls = () =>
  fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/auth/refresh')).length

describe('apiFetch — happy path', () => {
  it('unwraps the standard envelope and returns data', async () => {
    fetchMock.mockResolvedValueOnce(ok({ id: 'j1' }))
    await expect(apiFetch('/api/jobs')).resolves.toEqual({ id: 'j1' })
  })

  it('attaches the Bearer header when a token is stored', async () => {
    setToken('tok123')
    fetchMock.mockResolvedValueOnce(ok([]))
    await apiFetch('/api/jobs')
    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer tok123')
  })

  it('omits the Bearer header when there is no token', async () => {
    fetchMock.mockResolvedValueOnce(ok([]))
    await apiFetch('/api/jobs')
    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>
    expect(headers.Authorization).toBeUndefined()
  })
})

describe('apiFetch — non-401 errors do NOT log the user out', () => {
  // A 500 or a 422 is not an auth problem. Clearing the session on one would
  // dump the user at /login for a validation mistake.
  for (const status of [400, 403, 422, 500, 503]) {
    it(`throws ApiError(${status}) and keeps the session`, async () => {
      setToken('tok123')
      fetchMock.mockResolvedValueOnce(fail(status))

      await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ status })
      expect(getToken(), `${status} cleared the token`).toBe('tok123')
      expect(redirectedTo, `${status} redirected to login`).toBeNull()
    })
  }

  it('preserves the server error message and body', async () => {
    fetchMock.mockResolvedValueOnce(fail(422, 'title is required'))
    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({
      status: 422,
      message: 'title is required',
    })
  })
})

describe('apiFetch — 401 triggers exactly one refresh, then retries', () => {
  it('refreshes and replays the original request', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))            // original
      .mockResolvedValueOnce(ok({ refreshed: true })) // refresh endpoint
      .mockResolvedValueOnce(ok({ id: 'j1' }))     // retry

    await expect(apiFetch('/api/jobs')).resolves.toEqual({ id: 'j1' })
    expect(refreshCalls()).toBe(1)
  })

  it('coalesces concurrent 401s into a SINGLE refresh', async () => {
    setToken('stale')
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/api/auth/refresh')) return ok({ ok: true })
      // Every business request 401s once, then succeeds after the refresh.
      return refreshCalls() === 0 ? fail(401) : ok({ id: 'x' })
    })

    const results = await Promise.all([
      apiFetch('/api/jobs'),
      apiFetch('/api/candidates'),
      apiFetch('/api/interviews'),
    ])

    expect(results).toHaveLength(3)
    expect(refreshCalls(), 'each caller refreshed separately').toBe(1)
  })

  it('logs out when the refresh endpoint itself fails', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(fail(401)) // refresh rejected

    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ status: 401 })
    expect(getToken()).toBeNull()
    expect(redirectedTo).toBe('/login')
  })

  it('logs out when the retry is still 401', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ ok: true })) // refresh succeeded
      .mockResolvedValueOnce(fail(401))        // but the retry is still unauthorized

    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ status: 401 })
    expect(getToken()).toBeNull()
    expect(redirectedTo).toBe('/login')
  })
})

describe('apiFetch — a non-401 failure AFTER a successful refresh', () => {
  /**
   * The session is valid at this point: the refresh succeeded. A 403 or 422 on
   * the replayed request is an authorization or validation outcome, not an
   * expired session, and must not dump the user at /login.
   *
   * This matters more since the analytics routes started returning 403 to
   * interviewers — an interviewer whose token refreshed mid-session would
   * otherwise be logged out by a legitimate permission denial.
   */
  for (const status of [403, 422, 500]) {
    it(`surfaces ApiError(${status}) instead of logging out`, async () => {
      setToken('stale')
      fetchMock
        .mockResolvedValueOnce(fail(401))          // original
        .mockResolvedValueOnce(ok({ ok: true }))   // refresh OK
        .mockResolvedValueOnce(fail(status, 'real error')) // retry fails for another reason

      await expect(apiFetch('/api/jobs')).rejects.toMatchObject({
        status,
        message: 'real error',
      })
      expect(getToken(), `${status} after refresh cleared the token`).toBe('stale')
      expect(redirectedTo, `${status} after refresh redirected to login`).toBeNull()
    })
  }
})

describe('apiFetch — session expiry while already on an auth page (regression)', () => {
  /**
   * Regression guard for a loop this suite did not catch.
   *
   * AuthContext probes /api/auth/me on mount, on every route including /login.
   * Unauthenticated that 401s, the refresh 401s, and sessionExpired() assigned
   * window.location.href = '/login'. Assigning the CURRENT path is a full page
   * reload, so AuthContext remounted and probed again — an infinite reload that
   * presented as the UI hanging on a loading state, and which exhausted the
   * rate limiter until even /api/auth/refresh returned 429.
   *
   * The earlier tests asserted the redirect fires, but all ran as if the user
   * were on /dashboard. Being already on /login is the case that mattered.
   */
  const deadSession = () => {
    fetchMock
      .mockResolvedValueOnce(fail(401)) // original
      .mockResolvedValueOnce(fail(401)) // refresh also rejected
  }

  for (const page of ['/login', '/signup', '/login?from=%2Fjobs']) {
    it(`does NOT navigate when already on ${page}`, async () => {
      setPathname(page.split('?')[0])
      setToken('stale')
      deadSession()

      await expect(apiFetch('/api/auth/me')).rejects.toMatchObject({ status: 401 })
      expect(redirectedTo, 'navigating to the current page reloads it forever').toBeNull()
    })
  }

  // SYN-003: an invitation link is opened by someone with no account yet. The
  // session probe on mount 401s, and sending them to /login took the page away
  // before they could accept.
  it('does NOT navigate away from an invitation page', async () => {
    setPathname('/invite/some-token')
    setToken('stale')
    deadSession()

    await expect(apiFetch('/api/auth/me')).rejects.toMatchObject({ status: 401 })
    expect(redirectedTo, 'the invitee would lose the accept form').toBeNull()
  })

  // SYN-045: the same for someone who forgot their password — they are signed
  // out by definition, and the reset pages must stay on screen.
  // SYN-091: the link that confirms a new address is opened from an email, often in another browser.
  for (const page of ['/forgot-password', '/reset-password/some-token', '/confirm-email/some-token']) {
    it(`does NOT navigate away from ${page}`, async () => {
      setPathname(page)
      setToken('stale')
      deadSession()

      await expect(apiFetch('/api/auth/me')).rejects.toMatchObject({ status: 401 })
      expect(redirectedTo, 'the reset form would be taken away').toBeNull()
    })
  }

  // SYN-076: the landing page is public. A visitor with no account was sent to
  // /login the moment the session probe failed, so nobody signed out could read it.
  it('does NOT navigate away from the landing page', async () => {
    setPathname('/')
    deadSession()

    await expect(apiFetch('/api/auth/me')).rejects.toMatchObject({ status: 401 })
    expect(redirectedTo, 'a signed-out visitor could never read the landing page').toBeNull()
  })

  // "/" is matched exactly: every path starts with it, and a prefix match would
  // switch the redirect off everywhere.
  it('DOES still navigate from a protected page whose path merely starts with "/"', async () => {
    setPathname('/jobs')
    setToken('stale')
    deadSession()

    await expect(apiFetch('/api/auth/me')).rejects.toMatchObject({ status: 401 })
    expect(redirectedTo).toBe('/login')
  })

  it('still clears the stale token even though it does not navigate', async () => {
    setPathname('/login')
    setToken('stale')
    deadSession()

    await expect(apiFetch('/api/auth/me')).rejects.toMatchObject({ status: 401 })
    expect(getToken()).toBeNull()
  })

  it('DOES still navigate from a protected page', async () => {
    setPathname('/dashboard')
    setToken('stale')
    deadSession()

    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ status: 401 })
    expect(redirectedTo).toBe('/login')
  })
})

describe('apiFetchBlob — binary downloads get the same 401 recovery', () => {
  /**
   * Regression guard. The resume viewer, the resume download and two viewers in
   * InterviewConduct each hand-rolled `Authorization: Bearer` with raw fetch,
   * bypassing apiFetch entirely. That meant no refresh-on-401, so every one of
   * them broke the moment the 15-minute access token expired and stayed broken
   * until the user logged in again — presenting as "HTTP 401" in the viewer.
   */
  const pdf = (status = 200) =>
    new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), { status })

  it('returns the blob on a straight 200', async () => {
    setPathname('/candidates/abc')
    setToken('good')
    fetchMock.mockResolvedValueOnce(pdf())
    const blob = await apiFetchBlob('/api/candidates/abc/resume')
    expect(blob.size).toBeGreaterThan(0)
  })

  it('refreshes once on 401 and replays, instead of failing', async () => {
    setPathname('/candidates/abc')
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(pdf(401))                 // original
      .mockResolvedValueOnce(ok({ token: 'fresh' }))   // refresh
      .mockResolvedValueOnce(pdf())                    // replay

    const blob = await apiFetchBlob('/api/candidates/abc/resume')
    expect(blob.size).toBeGreaterThan(0)
    expect(refreshCalls()).toBe(1)
  })

  it('replays with the NEW token, not the expired one', async () => {
    setPathname('/candidates/abc')
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(pdf(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockResolvedValueOnce(pdf())

    await apiFetchBlob('/api/candidates/abc/resume')

    const replay = fetchMock.mock.calls.at(-1)!
    const sent = (replay[1] as RequestInit).headers as Record<string, string>
    expect(sent.Authorization, 'replayed with the dead token').toBe('Bearer fresh')
  })

  it('surfaces a non-401 failure as ApiError rather than logging out', async () => {
    setPathname('/candidates/abc')
    setToken('good')
    fetchMock.mockResolvedValueOnce(pdf(404))
    await expect(apiFetchBlob('/api/candidates/abc/resume')).rejects.toMatchObject({ status: 404 })
    expect(getToken()).toBe('good')
    expect(redirectedTo).toBeNull()
  })
})

describe('attemptRefresh persists the new access token', () => {
  // Without this the refresh "succeeded" while localStorage still held the
  // EXPIRED token, so the replay sent a dead credential and 401'd again.
  it('stores the token returned by /api/auth/refresh', async () => {
    setPathname('/dashboard')
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockResolvedValueOnce(ok({ id: 'j1' }))

    await apiFetch('/api/jobs')
    expect(getToken()).toBe('fresh')
  })

  it('still works when the refresh body carries no token (cookie-only)', async () => {
    setPathname('/dashboard')
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ user: { id: 'u1' } }))
      .mockResolvedValueOnce(ok({ id: 'j1' }))

    await expect(apiFetch('/api/jobs')).resolves.toEqual({ id: 'j1' })
  })
})

describe('replay after a refresh uses the NEW token (SYN-007 regression)', () => {
  /**
   * apiFetch and apiUpload built their Authorization header once and replayed
   * it after the refresh, so the replay carried the EXPIRED token. It only
   * worked because the backend preferred its HttpOnly access cookie over the
   * header. Where that cookie is absent (Safari, and now everywhere) the
   * replay 401'd and signed the user out despite a successful refresh.
   */
  const authOf = (call: unknown[]) => ((call[1] as RequestInit).headers as Record<string, string>).Authorization

  it('apiFetch', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockResolvedValueOnce(ok({ id: 'j1' }))

    await apiFetch('/api/jobs')
    expect(authOf(fetchMock.mock.calls[0])).toBe('Bearer stale')
    expect(authOf(fetchMock.mock.calls.at(-1)!), 'replayed with the dead token').toBe('Bearer fresh')
  })

  it('apiUpload', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockResolvedValueOnce(ok({ candidateId: 'c1' }))

    await expect(apiUpload('/api/candidates/upload', new FormData())).resolves.toEqual({ candidateId: 'c1' })
    expect(authOf(fetchMock.mock.calls.at(-1)!), 'replayed with the dead token').toBe('Bearer fresh')
  })
})

describe('cookie-based auth calls go to the app\'s own origin (SYN-007)', () => {
  // The refresh cookie must be first-party or Safari never stores it; see
  // tests/auth-proxy.test.ts. Everything else still goes straight to the API.
  const urlOf = (i: number) => String(fetchMock.mock.calls[i][0])

  it('login, signup and logout use a same-origin path', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok({ user: { id: 'u1' } })))
    await authApi.login('a@b.co', 'pw')
    await authApi.signup('a@b.co', 'pw', 'Ada', 'Co')
    await authApi.logout()
    expect([urlOf(0), urlOf(1), urlOf(2)]).toEqual(['/api/auth/login', '/api/auth/signup', '/api/auth/logout'])
  })

  it('the refresh uses a same-origin path', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockResolvedValueOnce(ok({ id: 'j1' }))
    await apiFetch('/api/jobs')
    expect(urlOf(1)).toBe('/api/auth/refresh')
  })

  it('/api/auth/me and every other call still go straight to the API', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok({})))
    await authApi.me()
    await apiFetch('/api/jobs')
    await apiFetch('/api/auth/login-history')   // only the exact sign-in paths are same-origin
    for (const i of [0, 1, 2]) expect(urlOf(i), urlOf(i)).toMatch(/^http:\/\/localhost:8787\/api\//)
  })

  it('accepting an invitation signs in, so it is same-origin; looking one up is not (SYN-003)', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok({ user: { id: 'u1' } })))
    await authApi.acceptInvite('tok', 'Dana', 'a long password')
    await authApi.invitation('tok/with?odd chars')
    expect(urlOf(0)).toBe('/api/auth/accept-invite')
    expect(urlOf(1)).toBe('http://localhost:8787/api/auth/invitations/tok%2Fwith%3Fodd%20chars')
  })
})

describe('a 401 from a sign-in call is an answer, not an expired session (SYN-064)', () => {
  // apiFetch treated every 401 as "session expired": a wrong password fired a
  // pointless refresh and showed "Session expired" on the login form. With the
  // refresh now forwarded through the app, that extra call also counts against
  // the API's rate limit (one bucket for everyone if AUTH_FORWARD_SECRET is missing, SYN-098).
  it('surfaces the API\'s message for a wrong password and does not try to refresh', async () => {
    setPathname('/login')
    fetchMock.mockResolvedValueOnce(fail(401, 'Invalid email or password'))

    await expect(authApi.login('a@b.co', 'wrong')).rejects.toMatchObject({ status: 401, message: 'Invalid email or password' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(refreshCalls()).toBe(0)
    expect(redirectedTo).toBeNull()
  })

  it('does the same for signup and logout', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(fail(401, 'nope')))
    await expect(authApi.signup('a@b.co', 'pw', 'Ada', 'Co')).rejects.toMatchObject({ status: 401, message: 'nope' })
    await expect(authApi.logout()).rejects.toMatchObject({ status: 401 })
    expect(refreshCalls()).toBe(0)
  })

  it('still refreshes on a 401 from /api/auth/me, which IS an expired session', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockResolvedValueOnce(ok({ id: 'u1' }))
    await expect(authApi.me()).resolves.toEqual({ id: 'u1' })
    expect(refreshCalls()).toBe(1)
  })
})

describe('apiErrorMessage', () => {
  it('prefers the first field-level validation message from a 422', () => {
    const err = new ApiError('Validation failed', 422, {
      details: { fieldErrors: { scheduled_at: ['scheduled_at must be in the future'] } },
    })
    expect(apiErrorMessage(err, 'fallback')).toBe('scheduled_at must be in the future')
  })

  it('falls back to the error message, then to the fallback', () => {
    expect(apiErrorMessage(new ApiError('Job not found', 404, { error: 'Job not found' }), 'fallback')).toBe('Job not found')
    expect(apiErrorMessage(new ApiError('Validation failed', 422, { details: { fieldErrors: {} } }), 'fallback')).toBe('Validation failed')
    expect(apiErrorMessage(new Error(''), 'fallback')).toBe('fallback')
    expect(apiErrorMessage('not an error', 'fallback')).toBe('fallback')
    expect(apiErrorMessage(null, 'fallback')).toBe('fallback')
  })
})

/**
 * SYN-059. When question generation failed, the panel went back to its empty
 * "Generate questions" state with no message: the user could not tell that it
 * had failed, why, or whether trying again would help.
 */
// Error contract: N/A — aiFailure() never throws; it turns any thrown value into a message.
describe('aiFailure — why an AI action failed, and whether trying again can help', () => {
  it('happy path: the AI gave no usable answer (503) — say so, and that a retry can help', () => {
    const f = aiFailure(new ApiError('All AI models exhausted without a valid response', 503))
    expect(f.message).toMatch(/did not give a usable answer/i)
    expect(f.message).not.toMatch(/exhausted|models/i) // the server's internal wording stays out
    expect(f.retry).toBe(true)
  })

  it('positive variants: a daily AI limit (503) is shown in the server\'s words — it says when it resets — and a retry will not help', () => {
    const company = "Your company's daily AI allowance is used (4980/5000 Neurons). Resets in 6h 27m at midnight UTC."
    expect(aiFailure(new ApiError(company, 503))).toEqual({ message: company, retry: false })
    const service = "The service's daily AI limit is reached. Resets in 2h 0m at midnight UTC."
    expect(aiFailure(new ApiError(service, 503))).toEqual({ message: service, retry: false })
  })

  it('positive variants: too many requests, and a server fault, can be tried again', () => {
    expect(aiFailure(new ApiError('Rate limit exceeded', 429))).toMatchObject({ retry: true })
    expect(aiFailure(new ApiError('Rate limit exceeded', 429)).message).toMatch(/wait a moment/i)
    expect(aiFailure(new ApiError('Internal server error', 500))).toMatchObject({ retry: true })
    expect(aiFailure(new ApiError('Bad gateway', 502)).message).toMatch(/server/i)
  })

  it('boundaries: 4xx is the same answer next time — shown as the server said it, no retry; 5xx can be tried again', () => {
    expect(aiFailure(new ApiError('Candidate not found', 404))).toEqual({ message: 'Candidate not found', retry: false })
    expect(aiFailure(new ApiError('Forbidden', 403))).toMatchObject({ retry: false })
    expect(aiFailure(new ApiError('Gone', 499))).toMatchObject({ retry: false })
    expect(aiFailure(new ApiError('Internal server error', 500))).toMatchObject({ retry: true })
    // 503 has its own rules; 504 is an ordinary server fault again.
    expect(aiFailure(new ApiError('Gateway timeout', 504)).message).toMatch(/went wrong on the server/i)
  })

  // The D1/KV quota guard also answers 503 with the word "limit" in it — and
  // with instructions for the operator. A recruiter must not be shown those.
  it('hostile wording: the usage-quota 503 is put in plain words, not shown as the server wrote it', () => {
    const quota = 'Daily KV writes quota reached (900 / 900). Resets at midnight UTC. Raise the limit in wrangler.toml or set QUOTA_LIMITS_ENABLED="false" to disable this guard.'
    const f = aiFailure(new ApiError(quota, 503))
    expect(f.retry).toBe(false)
    expect(f.message).not.toMatch(/wrangler|QUOTA_LIMITS_ENABLED|KV/)
    expect(f.message).toMatch(/daily usage limit/i)
    expect(f.message).toMatch(/midnight UTC/i)
  })

  it('a 422 keeps its field message, as apiErrorMessage gives it', () => {
    const err = new ApiError('Validation failed', 422, { details: { fieldErrors: { regenerate: ['Expected boolean'] } } })
    expect(aiFailure(err)).toEqual({ message: 'Expected boolean', retry: false })
  })

  it('invalid input: something that is not an API answer — the network failed — is a connection problem', () => {
    for (const err of [new TypeError('Failed to fetch'), new Error('boom'), 'a string', null, undefined]) {
      const f = aiFailure(err)
      expect(f.message, String(err)).toMatch(/could not reach the server/i)
      expect(f.retry, String(err)).toBe(true)
    }
  })

  it('empty: an API answer with no message still says something', () => {
    expect(aiFailure(new ApiError('', 409)).message.length).toBeGreaterThan(10)
    expect(aiFailure(new ApiError('', 503)).message).toMatch(/did not give a usable answer/i)
  })
})

describe('apiFetch — an error answer that is not JSON (SYN-059)', () => {
  // A gateway's HTML error page. It used to throw a SyntaxError, which every
  // caller read as "no connection".
  it('is an ApiError with the status of the answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })))
    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ status: 502 })
    await expect(apiFetch('/api/jobs')).rejects.toBeInstanceOf(ApiError)
  })
})

/**
 * SYN-031. A visitor with no session got two 401s in the console of every
 * public page. Before asking the API who the visitor is, the app now asks its
 * own origin whether a session could exist at all.
 */
describe('authApi.sessionPossible', () => {
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  it('asks the app\'s own origin, with the cookie, and reads the answer', async () => {
    fetchMock.mockResolvedValueOnce(answer({ session: true }))
    expect(await authApi.sessionPossible()).toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/auth/session')
    expect(init.credentials).toBe('include')
  })

  it('gives up after a few seconds rather than hold the page: the request carries a time limit', async () => {
    fetchMock.mockResolvedValueOnce(answer({ session: true }))
    await authApi.sessionPossible()
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('no refresh cookie: no session is possible', async () => {
    fetchMock.mockResolvedValueOnce(answer({ session: false }))
    expect(await authApi.sessionPossible()).toBe(false)
  })

  // When the question itself fails, the app must fall back to asking the API:
  // a broken check must never sign a user out.
  it('error contract: a failed check counts as "possible"', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await authApi.sessionPossible()).toBe(true)
    fetchMock.mockResolvedValueOnce(answer({ error: 'boom' }, 500))
    expect(await authApi.sessionPossible()).toBe(true)
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200 }))
    expect(await authApi.sessionPossible()).toBe(true)
    fetchMock.mockResolvedValueOnce(answer({ session: 'no' }))
    expect(await authApi.sessionPossible()).toBe(true)
  })
})


/**
 * SYN-048 — any failure of the refresh was read as "the session is over": a
 * dropped connection or a 5xx from /api/auth/refresh removed the token and sent
 * the user to the sign-in page, in the middle of their work. Only the API
 * refusing the refresh (401, 403) ends a session. Anything else keeps the token,
 * goes nowhere, and gives the caller an error it can retry.
 */
describe('a refresh that fails without a refusal keeps the session (SYN-048)', () => {
  const CALLS: [name: string, call: () => Promise<unknown>][] = [
    ['apiFetch', () => apiFetch('/api/jobs')],
    ['apiFetchBlob', () => apiFetchBlob('/api/candidates/c1/resume')],
    ['apiUpload', () => apiUpload('/api/candidates/upload', new FormData())],
  ]

  for (const [name, call] of CALLS) {
    for (const status of [500, 502, 503, 429]) {
      it(`${name}: a ${status} from the refresh keeps the token and does not navigate`, async () => {
        setToken('stale')
        fetchMock
          .mockResolvedValueOnce(fail(401))
          .mockResolvedValueOnce(fail(status)) // the refresh could not be done

        await expect(call()).rejects.toMatchObject({ status, message: REFRESH_UNAVAILABLE })
        expect(getToken(), 'the session must survive').toBe('stale')
        expect(redirectedTo).toBeNull()
      })
    }

    it(`${name}: no connection during the refresh keeps the token and does not navigate`, async () => {
      setToken('stale')
      fetchMock
        .mockResolvedValueOnce(fail(401))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))

      const error = await call().then(() => null, (e: unknown) => e)
      expect(error).toBeInstanceOf(ApiError)
      expect(error).toMatchObject({ status: 0, message: REFRESH_UNAVAILABLE })
      expect(getToken()).toBe('stale')
      expect(redirectedTo).toBeNull()
    })

    for (const status of [401, 403]) {
      it(`${name}: a ${status} from the refresh is a refusal — the session ends`, async () => {
        setToken('stale')
        fetchMock
          .mockResolvedValueOnce(fail(401))
          .mockResolvedValueOnce(fail(status))

        await expect(call()).rejects.toMatchObject({ status: 401, message: 'Session expired' })
        expect(getToken()).toBeNull()
        expect(redirectedTo).toBe('/login')
      })
    }
  }

  it('callers that share one failed refresh all get the retryable error, and none signs out', async () => {
    setToken('stale')
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(String(url).includes('/api/auth/refresh') ? fail(503) : fail(401)))

    const results = await Promise.allSettled([apiFetch('/api/jobs'), apiFetch('/api/candidates'), apiFetch('/api/interviews')])

    expect(results.map((r) => (r.status === 'rejected' ? (r.reason as ApiError).message : 'resolved'))).toEqual(Array(3).fill(REFRESH_UNAVAILABLE))
    expect(refreshCalls()).toBe(1)
    expect(getToken()).toBe('stale')
    expect(redirectedTo).toBeNull()
  })

  it('the next request can renew the session once the server answers again', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockRejectedValueOnce(new TypeError('Failed to fetch')) // refresh: no connection
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))            // refresh: works now
      .mockResolvedValueOnce(ok([{ id: 'job1' }]))

    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ message: REFRESH_UNAVAILABLE })
    vi.setSystemTime(Date.now() + 10_001)
    await expect(apiFetch('/api/jobs')).resolves.toEqual([{ id: 'job1' }])
    expect(getToken()).toBe('fresh')
    expect(redirectedTo).toBeNull()
  })

  // A kept session must not hammer the refresh while it is down: pollers and retries
  // would each ask again, against a rate limit (shared by every client without AUTH_FORWARD_SECRET, SYN-098).
  it('for 10 seconds after a failed refresh, further requests fail at once without asking again', async () => {
    setToken('stale')
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(String(url).includes('/api/auth/refresh') ? fail(503) : fail(401)))

    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ status: 503, message: REFRESH_UNAVAILABLE })
    vi.setSystemTime(Date.now() + 9_000)
    await expect(apiFetch('/api/candidates')).rejects.toMatchObject({ status: 503, message: REFRESH_UNAVAILABLE })
    await expect(apiFetchBlob('/api/candidates/c1/resume')).rejects.toMatchObject({ status: 503, message: REFRESH_UNAVAILABLE })
    await expect(apiUpload('/api/candidates/upload', new FormData())).rejects.toMatchObject({ status: 503, message: REFRESH_UNAVAILABLE })

    expect(refreshCalls(), 'only the first request may ask for a refresh').toBe(1)
    expect(getToken()).toBe('stale')
    expect(redirectedTo).toBeNull()
  })

  it('after those 10 seconds the next request asks again', async () => {
    setToken('stale')
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(String(url).includes('/api/auth/refresh') ? fail(503) : fail(401)))

    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ message: REFRESH_UNAVAILABLE })
    vi.setSystemTime(Date.now() + 10_001)
    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ message: REFRESH_UNAVAILABLE })

    expect(refreshCalls()).toBe(2)
  })

  it('a refusal during the wait is not possible to miss: once the wait is over, a refused refresh still ends the session', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(fail(503)) // refresh: down
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(fail(401)) // refresh: refused

    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ message: REFRESH_UNAVAILABLE })
    vi.setSystemTime(Date.now() + 10_001)
    await expect(apiFetch('/api/jobs')).rejects.toMatchObject({ status: 401, message: 'Session expired' })
    expect(getToken()).toBeNull()
    expect(redirectedTo).toBe('/login')
  })

  it('an AI panel offers "try again" for it, with its own sentence', () => {
    expect(aiFailure(new ApiError(REFRESH_UNAVAILABLE, 0))).toEqual({ message: REFRESH_UNAVAILABLE, retry: true })
    expect(aiFailure(new ApiError(REFRESH_UNAVAILABLE, 503))).toEqual({ message: REFRESH_UNAVAILABLE, retry: true })
    expect(aiFailure(new ApiError(REFRESH_UNAVAILABLE, 404))).toEqual({ message: REFRESH_UNAVAILABLE, retry: true })
  })

  it('the message says what to do, and is what a screen shows', () => {
    expect(apiErrorMessage(new ApiError(REFRESH_UNAVAILABLE, 0), 'fallback')).toBe(REFRESH_UNAVAILABLE)
    expect(REFRESH_UNAVAILABLE).toMatch(/try again/i)
  })
})

describe('apiUpload — after a refresh, an ordinary failure is not a sign-out (SYN-048)', () => {
  // The upload wrapped its whole replay in one catch: a 422 for the file, or a
  // dropped connection on the second try, removed the token and went to /login.
  for (const status of [403, 413, 422, 500]) {
    it(`a ${status} on the replayed upload surfaces as ApiError(${status}) and keeps the session`, async () => {
      setToken('stale')
      fetchMock
        .mockResolvedValueOnce(fail(401))
        .mockResolvedValueOnce(ok({ token: 'fresh' }))
        .mockResolvedValueOnce(fail(status, 'Only PDF and DOCX files are supported'))

      await expect(apiUpload('/api/candidates/upload', new FormData())).rejects.toMatchObject({ status, message: 'Only PDF and DOCX files are supported' })
      expect(getToken()).toBe('fresh')
      expect(redirectedTo).toBeNull()
    })
  }

  it('no connection on the replayed upload is not a sign-out', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await expect(apiUpload('/api/candidates/upload', new FormData())).rejects.toBeInstanceOf(TypeError)
    expect(getToken()).toBe('fresh')
    expect(redirectedTo).toBeNull()
  })

  it('a replay that is still 401 ends the session', async () => {
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockResolvedValueOnce(fail(401))

    await expect(apiUpload('/api/candidates/upload', new FormData())).rejects.toMatchObject({ status: 401 })
    expect(getToken()).toBeNull()
    expect(redirectedTo).toBe('/login')
  })

  // The old upload went to /login from /login when its second try was still 401.
  it('does not navigate when the replay is still 401 on a sign-in page', async () => {
    setPathname('/login')
    setToken('stale')
    fetchMock
      .mockResolvedValueOnce(fail(401))
      .mockResolvedValueOnce(ok({ token: 'fresh' }))
      .mockResolvedValueOnce(fail(401))

    await expect(apiUpload('/api/candidates/upload', new FormData())).rejects.toMatchObject({ status: 401 })
    expect(getToken()).toBeNull()
    expect(redirectedTo).toBeNull()
  })
})

describe('sessionEnded — which failure means "signed out" (SYN-048)', () => {
  it('a refusal from the API does', () => {
    expect(sessionEnded(new ApiError('Session expired', 401))).toBe(true)
    expect(sessionEnded(new ApiError('Forbidden', 403))).toBe(true)
  })

  it('a server error, a limit, no connection, or anything else does not', () => {
    for (const e of [new ApiError('x', 500), new ApiError('x', 503), new ApiError('x', 429), new ApiError(REFRESH_UNAVAILABLE, 0),
      new TypeError('Failed to fetch'), new Error('boom'), null, undefined, 'Session expired', { status: 401 }]) {
      expect(sessionEnded(e), String(e)).toBe(false)
    }
  })
})

/** SYN-139 — the upload dialog follows a whole batch with one request. */
describe('candidatesApi.processing', () => {
  it('sends one request for all the ids, to the batch route, and answers its items', async () => {
    const items = [{ id: 'a', processing_status: 'scoring', processing_error: null, overall_score: null }]
    fetchMock.mockResolvedValueOnce(ok({ items }))
    await expect(candidatesApi.processing(['a', 'b-2', 'c_3'])).resolves.toEqual({ items })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/candidates\/processing\?ids=a,b-2,c_3$/)
  })
})

describe('isForbidden', () => {
  it('is true for a 403 ApiError only', () => {
    expect(isForbidden(new ApiError('no', 403))).toBe(true)
    for (const e of [new ApiError('no', 401), new ApiError('no', 404), new Error('403'), null, undefined, 403]) expect(isForbidden(e), String(e)).toBe(false)
  })
  it('the team hooks, the audit hook and the audit screen name it (a source check of the wiring, not of behaviour)', () => {
    const read = (f: string) => readFileSync(resolve(process.cwd(), f), 'utf8')
    expect(read('hooks/queries/useTeam.ts')).toMatch(/useReloadOnForbidden/)
    expect(read('hooks/queries/useAudit.ts')).toMatch(/useReloadOnForbidden/)
    expect(read('hooks/useReloadOnForbidden.ts')).toMatch(/isForbidden/)
    expect(read('components/(recruiter)/AuditLog.tsx')).toMatch(/isForbidden/)
  })
})
