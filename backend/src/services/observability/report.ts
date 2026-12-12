import type { Env } from '../../types/bindings'
import { ZodError } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { AppError, ModelsExhaustedError } from '../../types/api'
import { loggablePath } from '../../middleware/logger'

/**
 * Where unhandled errors go (SYN-047). Before this, an exception in a request,
 * in the queue consumer or in the cron was a `console.error` that only
 * `wrangler tail` showed, to whoever was watching at that moment.
 *
 * `reportError()` writes one structured line — kept and searchable in Workers
 * Logs (`[observability]` in wrangler.toml) — and, when the SENTRY_DSN secret
 * is set, posts the same event to Sentry. No SDK: one `fetch` of one envelope.
 * It never throws and never delays the response.
 */
export interface ErrorContext {
  /** Which handler the error escaped from. */
  where: 'fetch' | 'queue' | 'scheduled'
  /** The id in the request log line and in the error body the caller received. */
  requestId?: string
  method?: string
  path?: string
  userId?: string | null
  companyId?: string | null
  /** Small facts about what was being done: a candidate id, an attempt number. Never request bodies. */
  extra?: Record<string, string | number | boolean | null | undefined>
}

const MAX_MESSAGE = 2000
const MAX_STACK = 8000
const CLIENT = 'synthire-worker/1.0'

/**
 * Errors someone must look at. Not the answers the API gives on purpose: a
 * 4xx — also the ones Hono and Zod throw for a malformed request, which anyone
 * can send without logging in — or a 503 from a guardrail (AI budget, quotas)
 * doing its job. "No model gave a usable answer" is a 503 too, and is reported.
 */
export function shouldReport(err: unknown): boolean {
  if (err instanceof ModelsExhaustedError) return true
  if (err instanceof ZodError) return false
  if (err instanceof HTTPException) return err.status >= 500
  if (!(err instanceof AppError)) return true
  return err.statusCode >= 500 && err.statusCode !== 503
}

/** Events sent to Sentry per minute, per Worker isolate. Every error still gets its log line. */
export const MAX_SENDS_PER_MINUTE = 20
/** A send that has not finished by then is dropped, so a slow Sentry cannot hold the Worker open. */
const SEND_TIMEOUT_MS = 5000

const budget = { windowStart: 0, sent: 0 }
/** True while this minute's sends are under the cap — an outage must not use up the tracker's quota. */
function canSend(now = Date.now()): boolean {
  if (now - budget.windowStart >= 60_000) { budget.windowStart = now; budget.sent = 0 }
  if (budget.sent >= MAX_SENDS_PER_MINUTE) return false
  budget.sent++
  return true
}
/** For tests: start a new minute. */
export function resetSendBudget(): void { budget.windowStart = 0; budget.sent = 0 }

/** `https://<key>@<host>/<path>/<project>` → where envelopes go. Null for anything else: reporting is then off. */
export function parseSentryDsn(dsn: string | null | undefined): { endpoint: string; publicKey: string } | null {
  if (typeof dsn !== 'string' || !dsn.trim()) return null
  let url: URL
  try { url = new URL(dsn.trim()) } catch { return null }
  const parts = url.pathname.split('/').filter(Boolean)
  const projectId = parts.pop()
  if (url.protocol !== 'https:' || !url.username || !projectId) return null
  const prefix = parts.length ? `/${parts.join('/')}` : ''
  return { endpoint: `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`, publicKey: url.username }
}

function describe(err: unknown): { name: string; message: string; stack: string } {
  if (err instanceof Error) {
    return { name: err.name || 'Error', message: String(err.message).slice(0, MAX_MESSAGE), stack: String(err.stack ?? '').slice(0, MAX_STACK) }
  }
  let text: string
  try { text = typeof err === 'string' ? err : JSON.stringify(err) ?? String(err) } catch { text = String(err) }
  return { name: 'NonError', message: text.slice(0, MAX_MESSAGE), stack: '' }
}

/**
 * A V8 stack as Sentry stack frames, oldest call first (SYN-096). Sentry groups
 * events by their frames; with the stack only as text it grouped them by
 * message, so one fault whose message carries an id opened an issue per id.
 * Lines that are not a `file:line:col` frame (native code) are skipped. It reads
 * the whole stack, not the copy cut at MAX_STACK, and starts after the message,
 * so a long message cannot cut a frame and a message cannot add one.
 */
function stackFrames(err: unknown): { function: string; filename: string; lineno: number; colno: number; in_app: boolean }[] {
  if (!(err instanceof Error)) return []
  const stack = String(err.stack ?? '')
  const head = `${err.name}: ${err.message}`
  const frames = []
  for (const line of (stack.startsWith(head) ? stack.slice(head.length) : stack).split('\n')) {
    const m = /^\s+at (?:async )?(?:(.+?) \()?(\S.*?):(\d+):(\d+)\)?$/.exec(line)
    if (m) frames.push({ function: m[1] ?? '?', filename: m[2], lineno: Number(m[3]), colno: Number(m[4]), in_app: !m[2].includes('node_modules') })
  }
  return frames.reverse().slice(-50) // the 50 innermost: a huge custom stack cannot make a huge event
}

/** The envelope for one error event: header line, item header line, event — newline separated. */
export function buildSentryEnvelope(
  err: unknown,
  context: ErrorContext,
  opts: { dsn: string; environment?: string; now?: Date; eventId?: string },
): string {
  const now = opts.now ?? new Date()
  const eventId = opts.eventId ?? crypto.randomUUID().replace(/-/g, '')
  const { name, message, stack } = describe(err)
  const frames = stackFrames(err)
  const tags: Record<string, string> = { where: context.where }
  if (context.requestId) tags.request_id = context.requestId
  if (context.companyId) tags.company_id = context.companyId

  const event = {
    event_id: eventId,
    timestamp: Math.floor(now.getTime() / 1000),
    platform: 'javascript',
    level: 'error',
    environment: opts.environment ?? 'unknown',
    tags,
    exception: { values: [{ type: name, value: message, ...(frames.length ? { stacktrace: { frames } } : {}) }] },
    ...(context.path ? { request: { method: context.method, url: loggablePath(context.path) } } : {}),
    ...(context.userId ? { user: { id: context.userId } } : {}),
    extra: { ...context.extra, stack },
  }
  return [
    JSON.stringify({ event_id: eventId, sent_at: now.toISOString(), dsn: opts.dsn }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n') + '\n'
}

/**
 * Records an error nobody handled. `ctx` keeps the Worker alive for the send;
 * without one the send is started and left to finish if it can.
 */
export function reportError(
  env: Pick<Env, 'SENTRY_DSN' | 'ENVIRONMENT'>,
  ctx: Pick<ExecutionContext, 'waitUntil'> | null,
  err: unknown,
  context: ErrorContext,
): void {
  try {
    const { name, message, stack } = describe(err)
    console.error(JSON.stringify({
      // First, so a caller's `extra` can never replace a field below.
      ...context.extra,
      level: 'error',
      where: context.where,
      requestId: context.requestId ?? null,
      name,
      message,
      ...(context.method ? { method: context.method } : {}),
      ...(context.path ? { path: loggablePath(context.path) } : {}),
      userId: context.userId ?? null,
      companyId: context.companyId ?? null,
      stack,
    }))

    const target = parseSentryDsn(env?.SENTRY_DSN)
    if (!target || !canSend()) return
    const send = fetch(target.endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${target.publicKey}, sentry_client=${CLIENT}`,
      },
      body: buildSentryEnvelope(err, context, { dsn: env.SENTRY_DSN!.trim(), environment: env.ENVIRONMENT }),
    }).then(
      (res) => { if (!res.ok) console.warn(`[report] Sentry answered ${res.status}`) },
      (sendErr) => console.warn('[report] could not reach Sentry', sendErr instanceof Error ? sendErr.message : String(sendErr)),
    )
    if (ctx) ctx.waitUntil(send)
  } catch (reportErr) {
    // The reporter must never be the reason a request fails.
    try { console.warn('[report] reporting failed', reportErr instanceof Error ? reportErr.message : String(reportErr)) } catch { /* nothing left to do */ }
  }
}
