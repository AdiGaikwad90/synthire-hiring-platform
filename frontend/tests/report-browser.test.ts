import { describe, it, expect } from 'vitest'
import type { ErrorEvent, Breadcrumb } from '@sentry/browser'
import { prepareEvent, prepareBreadcrumb, MAX_EVENTS_PER_PAGE } from '@/lib/report-browser'
import { ApiError } from '@/lib/api'

/**
 * SYN-095. What the browser sends to Sentry, and what it keeps back. These
 * are the SDK's beforeSend and beforeBreadcrumb hooks.
 */

const event = (over: Partial<ErrorEvent> = {}): ErrorEvent => ({ type: undefined, exception: { values: [{ type: 'Error', value: 'x' }] }, ...over })
const fresh = () => ({ sent: 0 })

describe('prepareEvent — what is sent', () => {
  it('sends an ordinary error', () => {
    expect(prepareEvent(event(), { originalException: new Error('bug') }, fresh(), true)).not.toBeNull()
  })

  it('sends an event that has no original exception (a message)', () => {
    expect(prepareEvent(event(), {}, fresh(), true)).not.toBeNull()
  })

  it('groups every "API unreachable" failure into one issue while the browser is online', () => {
    for (const message of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.', 'Failed to fetch (api.example.com)']) {
      const out = prepareEvent(event(), { originalException: new TypeError(message) }, fresh(), true)
      expect(out?.fingerprint, message).toEqual(['api-unreachable'])
    }
  })
})

describe('prepareEvent — what is kept back', () => {
  it('drops an API error: a 4xx is an answer on purpose, a 5xx the backend already reported', () => {
    for (const status of [400, 401, 404, 422, 429, 500, 503]) {
      expect(prepareEvent(event(), { originalException: new ApiError('no', status) }, fresh(), true), String(status)).toBeNull()
    }
  })

  it('drops a network failure while the browser is offline', () => {
    expect(prepareEvent(event(), { originalException: new TypeError('Failed to fetch') }, fresh(), false)).toBeNull()
  })

  it('keeps an ordinary TypeError (a bug) even when offline', () => {
    expect(prepareEvent(event(), { originalException: new TypeError("Cannot read properties of undefined (reading 'x')") }, fresh(), false)).not.toBeNull()
  })

  it(`sends at most ${MAX_EVENTS_PER_PAGE} events per page load`, () => {
    const state = fresh()
    const results = Array.from({ length: MAX_EVENTS_PER_PAGE + 3 }, () => prepareEvent(event(), { originalException: new Error('loop') }, state, true))
    expect(results.filter(Boolean)).toHaveLength(MAX_EVENTS_PER_PAGE)
    expect(results.at(-1)).toBeNull()
  })

  it('does not count a dropped event against the cap', () => {
    const state = fresh()
    prepareEvent(event(), { originalException: new ApiError('no', 404) }, state, true)
    expect(state.sent).toBe(0)
  })
})

describe('prepareEvent — scrubbing', () => {
  it('removes tokens and query strings from the page URL, the referrer and the breadcrumbs', () => {
    const out = prepareEvent(event({
      request: { url: 'https://app.test/invite/s3cr3t?x=1', query_string: 'x=1', headers: { Referer: 'https://app.test/reset-password/s3cr3t', 'User-Agent': 'UA' } },
      breadcrumbs: [
        { category: 'navigation', data: { from: '/invite/s3cr3t', to: '/login?from=/jobs' } },
        { category: 'fetch', data: { url: 'https://api.test/api/auth/invitations/s3cr3t', method: 'GET' } },
      ],
    }), { originalException: new Error('bug') }, fresh(), true)!
    expect(out.request?.url).toBe('https://app.test/invite/:token')
    expect(out.request).not.toHaveProperty('query_string')
    expect(out.request?.headers).toEqual({ Referer: 'https://app.test/reset-password/:token', 'User-Agent': 'UA' })
    expect(out.breadcrumbs?.[0].data).toEqual({ from: '/invite/:token', to: '/login' })
    expect(out.breadcrumbs?.[1].data).toEqual({ url: 'https://api.test/api/auth/invitations/:token', method: 'GET' })
    expect(JSON.stringify(out)).not.toContain('s3cr3t')
  })
})

describe('prepareBreadcrumb', () => {
  it('drops console breadcrumbs: logs can hold candidate data', () => {
    expect(prepareBreadcrumb({ category: 'console', message: 'Jane Doe resume' })).toBeNull()
  })

  it('scrubs the URL of a navigation or a request', () => {
    expect(prepareBreadcrumb({ category: 'navigation', data: { from: '/', to: '/invite/s3cr3t' } })?.data).toEqual({ from: '/', to: '/invite/:token' })
    expect(prepareBreadcrumb({ category: 'xhr', data: { url: '/api/x?token=s3cr3t', status_code: 200 } })?.data).toEqual({ url: '/api/x', status_code: 200 })
  })

  it('keeps a click breadcrumb as it is', () => {
    const click: Breadcrumb = { category: 'ui.click', message: 'button.tsBtn' }
    expect(prepareBreadcrumb(click)).toEqual(click)
  })
})
