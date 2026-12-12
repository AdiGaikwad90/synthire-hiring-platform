/**
 * POST /api/relay — the browser's Sentry envelopes, forwarded (SYN-097).
 *
 * Ad blockers and some company networks block Sentry's own address, so the
 * SDK sends to this origin instead (`tunnel` in lib/report-browser.ts). Only
 * an envelope whose header names this app's own DSN is forwarded, and always
 * to that DSN's endpoint — never to an address taken from the request.
 */
import { parseSentryDsn } from '@/lib/sentry'

export const runtime = 'edge'

/** Far above a browser error event; a bigger body is not one of ours. */
const MAX_BYTES = 1024 * 1024

export async function POST(request: Request) {
  const own = parseSentryDsn(process.env.NEXT_PUBLIC_SENTRY_DSN)
  if (!own) return new Response(null, { status: 404 })

  if (Number(request.headers.get('content-length')) > MAX_BYTES) return new Response(null, { status: 413 })
  const body = await request.arrayBuffer()
  if (body.byteLength > MAX_BYTES) return new Response(null, { status: 413 })
  let header: unknown
  try { header = JSON.parse(new TextDecoder().decode(body).split('\n', 1)[0]) } catch { header = null }
  const dsn = parseSentryDsn((header as { dsn?: unknown } | null)?.dsn)
  if (!dsn || dsn.endpoint !== own.endpoint || dsn.publicKey !== own.publicKey) return new Response(null, { status: 400 })

  try {
    const res = await fetch(own.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-sentry-envelope' }, body })
    // The SDK backs off on these two; without them it keeps sending into a refusal.
    const headers = new Headers()
    for (const name of ['Retry-After', 'X-Sentry-Rate-Limits']) {
      const value = res.headers.get(name)
      if (value) headers.set(name, value)
    }
    return new Response(null, { status: res.status, headers })
  } catch {
    return new Response(null, { status: 502 })
  }
}
