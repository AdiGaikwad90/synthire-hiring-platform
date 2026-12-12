import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { parseSentryDsn, scrubUrl, buildEnvelope } from '@/lib/sentry'
import { reportServerError, resetServerSendBudget, MAX_SERVER_SENDS_PER_MINUTE } from '@/lib/report-server'

/**
 * SYN-095. The frontend reports errors to Sentry. lib/sentry.ts holds what the
 * browser and the server reporter share; lib/report-server.ts sends the errors
 * of the frontend's own server code (the auth forwarder, the middleware).
 */

const DSN = 'https://abc123@o42.ingest.us.sentry.io/4512554728357888'

describe('parseSentryDsn — happy path', () => {
  it('finds the ingest origin, the envelope endpoint and the public key', () => {
    expect(parseSentryDsn(DSN)).toEqual({
      endpoint: 'https://o42.ingest.us.sentry.io/api/4512554728357888/envelope/',
      publicKey: 'abc123',
    })
  })

  it('keeps a path prefix (self-hosted Sentry under a sub-path)', () => {
    expect(parseSentryDsn('https://k@sentry.example.com/sub/7')?.endpoint).toBe('https://sentry.example.com/sub/api/7/envelope/')
  })

  it('ignores whitespace around the value (a pasted variable)', () => {
    expect(parseSentryDsn(`  ${DSN}\n`)?.publicKey).toBe('abc123')
  })
})

describe('parseSentryDsn — invalid input turns reporting off', () => {
  const bad: unknown[] = [undefined, null, '', '   ', 'not a url', 'http://abc@o42.ingest.sentry.io/1', 'https://o42.ingest.sentry.io/1', 'https://abc@o42.ingest.sentry.io/', 42]
  it('returns null for each', () => {
    for (const v of bad) expect(parseSentryDsn(v), `${JSON.stringify(v)} must be refused`).toBeNull()
  })
})

describe('scrubUrl — removes secrets from URLs', () => {
  it('replaces the token of an invitation or password-reset link', () => {
    expect(scrubUrl('/invite/s3cr3t')).toBe('/invite/:token')
    expect(scrubUrl('https://app.test/reset-password/s3cr3t')).toBe('https://app.test/reset-password/:token')
    expect(scrubUrl('https://api.test/api/auth/invitations/s3cr3t')).toBe('https://api.test/api/auth/invitations/:token')
  })

  it('replaces the token of a link that confirms a new address (SYN-091)', () => {
    expect(scrubUrl('https://app.test/confirm-email/s3cr3t')).toBe('https://app.test/confirm-email/:token')
  })

  it('drops the query string and the fragment (unsubscribe tokens, ?from=)', () => {
    expect(scrubUrl('https://api.test/api/email/unsubscribe?token=s3cr3t')).toBe('https://api.test/api/email/unsubscribe')
    expect(scrubUrl('/login?from=/jobs#top')).toBe('/login')
    expect(scrubUrl('/invite/s3cr3t?x=1')).toBe('/invite/:token')
  })

  it('leaves an ordinary path as it is', () => {
    expect(scrubUrl('/jobs/job-1/candidates')).toBe('/jobs/job-1/candidates')
    expect(scrubUrl('/invite/')).toBe('/invite/')
  })

  it('passes a value that is not a string through unchanged', () => {
    expect(scrubUrl(undefined)).toBeUndefined()
  })
})

describe('buildEnvelope', () => {
  const now = new Date('2026-12-06T12:00:00Z')

  it('writes the header, the item header and the event, newline separated', () => {
    const lines = buildEnvelope(new Error('boom'), { where: 'auth-forwarder', path: '/api/auth/login' }, {
      dsn: DSN, environment: 'production', release: 'abc', now, eventId: 'e1',
    }).trimEnd().split('\n').map((l) => JSON.parse(l))
    expect(lines[0]).toEqual({ event_id: 'e1', sent_at: now.toISOString(), dsn: DSN })
    expect(lines[1]).toEqual({ type: 'event' })
    expect(lines[2]).toMatchObject({
      event_id: 'e1', level: 'error', environment: 'production', release: 'abc',
      tags: { where: 'auth-forwarder', runtime: 'edge' },
      exception: { values: [{ type: 'Error', value: 'boom' }] },
      request: { url: '/api/auth/login' },
    })
    expect(lines[2].extra.stack).toContain('boom')
  })

  it('scrubs the path and omits release and request when there are none', () => {
    const event = JSON.parse(buildEnvelope('text', { where: 'middleware', path: '/invite/s3cr3t?a=1' }, { dsn: DSN, now }).trimEnd().split('\n')[2])
    expect(event.request.url).toBe('/invite/:token')
    expect(event.exception.values[0]).toEqual({ type: 'NonError', value: 'text' })
    expect(event).not.toHaveProperty('release')
    expect(event.environment).toBe('unknown')
    const bare = JSON.parse(buildEnvelope(null, { where: 'middleware' }, { dsn: DSN, now }).trimEnd().split('\n')[2])
    expect(bare).not.toHaveProperty('request')
  })
})

describe('reportServerError', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  beforeEach(() => {
    resetServerSendBudget()
    fetchMock = vi.fn().mockResolvedValue(new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

  it('writes one log line and sends nothing without a DSN', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '')
    await reportServerError(new Error('boom'), { where: 'middleware' })
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts the envelope to the DSN endpoint with the auth header', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN)
    vi.stubEnv('NEXT_PUBLIC_SENTRY_ENVIRONMENT', 'production')
    await reportServerError(new Error('boom'), { where: 'auth-forwarder' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://o42.ingest.us.sentry.io/api/4512554728357888/envelope/')
    expect(new Headers(init.headers).get('x-sentry-auth')).toContain('sentry_key=abc123')
    expect(String(init.body)).toContain('"environment":"production"')
  })

  it(`stops sending after ${MAX_SERVER_SENDS_PER_MINUTE} a minute, but still logs every error`, async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN)
    for (let i = 0; i <= MAX_SERVER_SENDS_PER_MINUTE; i++) await reportServerError(new Error(`e${i}`), { where: 'middleware' })
    expect(fetchMock).toHaveBeenCalledTimes(MAX_SERVER_SENDS_PER_MINUTE)
    expect(console.error).toHaveBeenCalledTimes(MAX_SERVER_SENDS_PER_MINUTE + 1)
  })

  it('never throws: not when Sentry is unreachable, not when Sentry refuses', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN)
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(reportServerError(new Error('a'), { where: 'middleware' })).resolves.toBeUndefined()
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429 }))
    await expect(reportServerError(new Error('b'), { where: 'middleware' })).resolves.toBeUndefined()
    expect(console.warn).toHaveBeenCalledTimes(2)
  })

  it('never throws when the error cannot even be described', async () => {
    const hostile = { toString() { throw new Error('no') }, toJSON() { throw new Error('no') } }
    await expect(reportServerError(hostile, { where: 'middleware' })).resolves.toBeUndefined()
  })
})
