import { buildEnvelope, describeError, parseSentryDsn, scrubUrl, type ServerErrorContext } from './sentry'

/**
 * Errors of the frontend's own server code — the auth forwarder, the
 * middleware — to Sentry (SYN-095). The browser SDK cannot run in workerd, so
 * this is one `fetch` of one envelope, like the backend's reporter (SYN-047).
 * It writes one log line for every error, never throws, and never delays the
 * response: on Cloudflare the send is handed to the request's waitUntil.
 */

/** Events sent per minute, per isolate. Every error still gets its log line. */
export const MAX_SERVER_SENDS_PER_MINUTE = 20
/** A send that has not finished by then is dropped. */
const SEND_TIMEOUT_MS = 5000

const budget = { windowStart: 0, sent: 0 }
function canSend(now = Date.now()): boolean {
  if (now - budget.windowStart >= 60_000) { budget.windowStart = now; budget.sent = 0 }
  if (budget.sent >= MAX_SERVER_SENDS_PER_MINUTE) return false
  budget.sent++
  return true
}
/** For tests: start a new minute. */
export function resetServerSendBudget(): void { budget.windowStart = 0; budget.sent = 0 }

/**
 * The request's waitUntil on Cloudflare Pages. next-on-pages keeps the request
 * context under this global symbol; its own getRequestContext() reads the same
 * symbol but imports `server-only`, which the test runner refuses. Absent under
 * `next dev` and in tests — the send is then awaited by whoever awaits us.
 */
function waitUntil(): ((p: Promise<unknown>) => void) | null {
  const ctx = (globalThis as Record<symbol, { ctx?: { waitUntil?: (p: Promise<unknown>) => void } } | undefined>)[
    Symbol.for('__cloudflare-request-context__')
  ]?.ctx
  return ctx?.waitUntil ? ctx.waitUntil.bind(ctx) : null
}

export async function reportServerError(err: unknown, context: ServerErrorContext): Promise<void> {
  try {
    const { name, message, stack } = describeError(err)
    console.error(JSON.stringify({ level: 'error', where: context.where, path: scrubUrl(context.path) ?? null, name, message, stack }))

    const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN
    const target = parseSentryDsn(dsn)
    if (!target || !canSend()) return
    const send = fetch(target.endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${target.publicKey}, sentry_client=synthire-frontend-edge/1.0`,
      },
      body: buildEnvelope(err, context, {
        dsn: dsn!.trim(),
        environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
        release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
      }),
    }).then(
      (res) => { if (!res.ok) console.warn(`[report] Sentry answered ${res.status}`) },
      (sendErr) => console.warn('[report] could not reach Sentry', sendErr instanceof Error ? sendErr.message : String(sendErr)),
    )
    const keepAlive = waitUntil()
    if (keepAlive) keepAlive(send)
    else await send
  } catch (reportErr) {
    // The reporter must never be the reason a request fails.
    try { console.warn('[report] reporting failed', reportErr instanceof Error ? reportErr.message : String(reportErr)) } catch { /* nothing left to do */ }
  }
}
