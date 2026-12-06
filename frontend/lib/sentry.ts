/**
 * What the browser reporter and the server reporter share (SYN-095).
 *
 * Configuration comes from three build-time variables, inlined by Next:
 * NEXT_PUBLIC_SENTRY_DSN (none = reporting off), NEXT_PUBLIC_SENTRY_ENVIRONMENT
 * and NEXT_PUBLIC_SENTRY_RELEASE (the commit). A browser DSN is public by design.
 */

/** `https://<key>@<host>/<path>/<project>` → where envelopes go. Null for anything else: reporting is then off. */
export function parseSentryDsn(dsn: unknown): { origin: string; endpoint: string; publicKey: string } | null {
  if (typeof dsn !== 'string' || !dsn.trim()) return null
  let url: URL
  try { url = new URL(dsn.trim()) } catch { return null }
  const parts = url.pathname.split('/').filter(Boolean)
  const projectId = parts.pop()
  if (url.protocol !== 'https:' || !url.username || !projectId) return null
  const prefix = parts.length ? `/${parts.join('/')}` : ''
  return { origin: url.origin, endpoint: `${url.origin}${prefix}/api/${projectId}/envelope/`, publicKey: url.username }
}

/**
 * A URL without its secrets: the token of an invitation or password-reset link
 * (in the page path and in the API path) becomes `:token`, and the query string
 * and fragment go (an unsubscribe token, `?from=`).
 */
export function scrubUrl<T>(url: T): T {
  if (typeof url !== 'string') return url
  return url.replace(/[?#].*$/s, '').replace(/\/(invite|reset-password|invitations)\/[^/]+/g, '/$1/:token') as T
}

const MAX_MESSAGE = 2000
const MAX_STACK = 8000

export function describeError(err: unknown): { name: string; message: string; stack: string } {
  if (err instanceof Error) {
    return { name: err.name || 'Error', message: String(err.message).slice(0, MAX_MESSAGE), stack: String(err.stack ?? '').slice(0, MAX_STACK) }
  }
  let text: string
  try { text = typeof err === 'string' ? err : JSON.stringify(err) ?? String(err) } catch { text = '[error that cannot be described]' }
  return { name: 'NonError', message: text.slice(0, MAX_MESSAGE), stack: '' }
}

export interface ServerErrorContext {
  /** Which server code the error escaped from. */
  where: 'auth-forwarder' | 'middleware' | 'render'
  /** The path that was asked for. Scrubbed before it is sent. */
  path?: string
}

/** One error event for the frontend's server code, as a Sentry envelope. The stack goes as text, like the backend's (SYN-096). */
export function buildEnvelope(
  err: unknown,
  context: ServerErrorContext,
  opts: { dsn: string; environment?: string; release?: string; now?: Date; eventId?: string },
): string {
  const now = opts.now ?? new Date()
  const eventId = opts.eventId ?? crypto.randomUUID().replace(/-/g, '')
  const { name, message, stack } = describeError(err)
  const event = {
    event_id: eventId,
    timestamp: Math.floor(now.getTime() / 1000),
    platform: 'javascript',
    level: 'error',
    environment: opts.environment || 'unknown',
    ...(opts.release ? { release: opts.release } : {}),
    tags: { where: context.where, runtime: 'edge' },
    exception: { values: [{ type: name, value: message }] },
    ...(context.path ? { request: { url: scrubUrl(context.path) } } : {}),
    extra: { stack },
  }
  return [
    JSON.stringify({ event_id: eventId, sent_at: now.toISOString(), dsn: opts.dsn }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n') + '\n'
}
