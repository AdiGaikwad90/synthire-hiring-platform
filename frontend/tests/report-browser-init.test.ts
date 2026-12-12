import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('@sentry/browser', () => ({ init: vi.fn(), captureException: vi.fn(), setUser: vi.fn(), setTag: vi.fn() }))

/**
 * SYN-097. The SDK sent envelopes straight to Sentry's address, which ad
 * blockers block. It now sends them to the app's own /api/relay.
 */
describe('initErrorReporting — where events go (SYN-097)', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

  it("sends events through the app's own /api/relay", async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://abc123@o42.ingest.us.sentry.io/4512554728357888')
    vi.stubGlobal('window', {})
    const Sentry = await import('@sentry/browser')
    const { initErrorReporting } = await import('@/lib/report-browser')
    initErrorReporting()
    expect(vi.mocked(Sentry.init)).toHaveBeenCalledWith(expect.objectContaining({ tunnel: '/api/relay' }))
  })

  it('starts nothing without a DSN', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '')
    vi.stubGlobal('window', {})
    const Sentry = await import('@sentry/browser')
    vi.mocked(Sentry.init).mockClear()
    const { initErrorReporting } = await import('@/lib/report-browser')
    initErrorReporting()
    expect(vi.mocked(Sentry.init)).not.toHaveBeenCalled()
  })
})
