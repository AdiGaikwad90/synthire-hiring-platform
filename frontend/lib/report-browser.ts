import * as Sentry from '@sentry/browser'
import type { Breadcrumb, ErrorEvent, EventHint } from '@sentry/browser'
import { ApiError } from './api'
import { parseSentryDsn, scrubUrl } from './sentry'

/**
 * Errors in the browser go to Sentry (SYN-095): errors and promise rejections
 * nothing handled, what the error pages show, and failed queries that are not
 * an answer from the API. Off without NEXT_PUBLIC_SENTRY_DSN (local, tests).
 * No tracing, no session replay (it would record resumes), no console breadcrumbs.
 */

/** Events per page load. A loop that throws on every render must not use up the quota the backend shares. */
export const MAX_EVENTS_PER_PAGE = 20

/** What browsers say when a request got no answer at all (Chrome, Safari, Firefox), with or without the SDK's "(host)". */
const NETWORK_FAILURE = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?)( \(.+\))?$/

function scrubBreadcrumbData(data: Breadcrumb['data']): Breadcrumb['data'] {
  if (!data) return data
  const out = { ...data }
  for (const key of ['url', 'from', 'to']) if (key in out) out[key] = scrubUrl(out[key])
  return out
}

/** The SDK's beforeBreadcrumb: no console lines (logs can hold candidate data), no tokens in URLs. */
export function prepareBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  if (crumb.category === 'console') return null
  return crumb.data ? { ...crumb, data: scrubBreadcrumbData(crumb.data) } : crumb
}

/** The SDK's beforeSend. Null drops the event. */
export function prepareEvent(event: ErrorEvent, hint: EventHint, state: { sent: number }, online: boolean): ErrorEvent | null {
  const err = hint.originalException
  // A 4xx is an answer on purpose; a 5xx the backend has already reported, with its request id.
  if (err instanceof ApiError) return null
  const unreachable = err instanceof TypeError && NETWORK_FAILURE.test(err.message)
  if (unreachable && !online) return null
  if (state.sent >= MAX_EVENTS_PER_PAGE) return null
  state.sent++

  const out: ErrorEvent = { ...event }
  // A CORS mistake or an API outage fails every request: one issue, not one per screen.
  if (unreachable) out.fingerprint = ['api-unreachable']
  if (out.request) {
    const { query_string: _dropped, ...request } = out.request
    out.request = {
      ...request,
      url: scrubUrl(request.url),
      ...(request.headers ? { headers: { ...request.headers, ...(request.headers.Referer ? { Referer: scrubUrl(request.headers.Referer) } : {}) } } : {}),
    }
  }
  if (out.breadcrumbs) out.breadcrumbs = out.breadcrumbs.map((c) => ({ ...c, data: scrubBreadcrumbData(c.data) }))
  return out
}

let started = false

/** Starts the SDK once, in the browser, when a DSN was built in. */
export function initErrorReporting(): void {
  if (started || typeof window === 'undefined') return
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN
  if (!parseSentryDsn(dsn)) return
  started = true
  const state = { sent: 0 }
  Sentry.init({
    dsn,
    // The app's own origin, not Sentry's address, which ad blockers block (SYN-097).
    tunnel: '/api/relay',
    environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || 'unknown',
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
    // Nothing about the person beyond the id set below: no IP address, cookies,
    // bodies or query strings. Headers: the browser and the (scrubbed) referrer only.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: ['User-Agent', 'Referer'] }, response: false },
      httpBodies: [],
      urlQueryParams: false,
    },
    // The SDK would otherwise rewrite "Failed to fetch" in the app's own errors too.
    enhanceFetchErrorMessages: 'report-only',
    ignoreErrors: [/ResizeObserver loop/],
    denyUrls: [/^(chrome|moz|safari(-web)?)-extension:\/\//],
    beforeBreadcrumb: prepareBreadcrumb,
    beforeSend: (event, hint) => prepareEvent(event, hint, state, navigator.onLine),
  })
}

/** For an error something caught and shows (the error pages, React Query). Does nothing while reporting is off. */
export function reportError(err: unknown): void {
  if (started) Sentry.captureException(err)
}

/** Who was signed in: the user id and the company, never a name or an address. */
export function setReportingUser(user: { id: string; company_id: string } | null): void {
  if (!started) return
  Sentry.setUser(user ? { id: user.id } : null)
  Sentry.setTag('company_id', user?.company_id)
}
