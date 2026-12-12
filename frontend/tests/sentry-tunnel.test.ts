import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { POST } from '@/app/api/relay/route'

/**
 * SYN-097. The browser sent its errors straight to Sentry's address
 * (`*.ingest.us.sentry.io`). Ad blockers and some company networks block that
 * address, so errors from those browsers never arrived. The browser now sends
 * them to the app's own origin, /api/relay, and this handler forwards them —
 * only envelopes for the app's own Sentry project, and nothing else.
 */
const DSN = 'https://abc123@o42.ingest.us.sentry.io/4512554728357888'
const ENDPOINT = 'https://o42.ingest.us.sentry.io/api/4512554728357888/envelope/'

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN)
  fetchMock = vi.fn(async () => new Response('{"id":"e1"}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

const envelope = (dsn: unknown, rest = '{"type":"event"}\n{"message":"boom"}\n') =>
  `${JSON.stringify({ event_id: 'a'.repeat(32), sent_at: '2026-12-12T00:00:00.000Z', ...(dsn === undefined ? {} : { dsn }) })}\n${rest}`
const relay = (body: string) => POST(new Request('https://app.test/api/relay', { method: 'POST', body }))

describe('POST /api/relay — happy path (SYN-097)', () => {
  it("forwards an envelope for the app's own project to Sentry, unchanged, and answers with Sentry's status", async () => {
    const body = envelope(DSN)
    const res = await relay(body)
    expect(res.status).toBe(200)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(ENDPOINT)
    expect(init.method).toBe('POST')
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(body)
    expect(new Headers(init.headers).get('content-type')).toBe('application/x-sentry-envelope')
  })

  it("positive variant: Sentry's refusal (429) is passed back with its limits, so the SDK backs off", async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '60', 'X-Sentry-Rate-Limits': '60:error:organization' } }))
    const res = await relay(envelope(DSN))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('60')
    expect(res.headers.get('x-sentry-rate-limits')).toBe('60:error:organization')
  })
})

describe('POST /api/relay — hostile and invalid input (SYN-097)', () => {
  it('refuses an envelope for another project, another key or another host, and sends nothing', async () => {
    for (const dsn of [
      'https://abc123@o42.ingest.us.sentry.io/999',
      'https://otherkey@o42.ingest.us.sentry.io/4512554728357888',
      'https://abc123@evil.example.com/4512554728357888',
    ]) {
      expect((await relay(envelope(dsn))).status, dsn).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a body whose first line is not a JSON header naming the DSN', async () => {
    for (const body of ['', 'not json\n{}', envelope(undefined), envelope(42), '[]\n{}', `${JSON.stringify({ dsn: DSN })}X`]) {
      expect((await relay(body)).status, JSON.stringify(body).slice(0, 40)).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('boundary: refuses an envelope over 1 MB (bytes, not characters) without sending it', async () => {
    // 400,000 three-byte characters: 1.2 MB, though only 400,000 characters long.
    const res = await relay(envelope(DSN, `{"type":"event"}\n${'€'.repeat(400_000)}\n`))
    expect(res.status).toBe(413)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('boundary: refuses a declared Content-Length over 1 MB before reading the body', async () => {
    const req = new Request('https://app.test/api/relay', { method: 'POST', body: envelope(DSN), headers: { 'Content-Length': String(2 * 1024 * 1024) } })
    expect((await POST(req)).status).toBe(413)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('POST /api/relay — error contract (SYN-097)', () => {
  it('answers 404 and sends nothing when reporting is off (no DSN built in)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '')
    expect((await relay(envelope(DSN))).status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('answers 502 when Sentry cannot be reached, without throwing', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect((await relay(envelope(DSN))).status).toBe(502)
  })
})
