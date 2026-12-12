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

  const body = await request.text()
  if (body.length > MAX_BYTES) return new Response(null, { status: 413 })
  let header: unknown
  try { header = JSON.parse(body.slice(0, body.indexOf('\n'))) } catch { header = null }
  const dsn = parseSentryDsn((header as { dsn?: unknown } | null)?.dsn)
  if (!dsn || dsn.endpoint !== own.endpoint || dsn.publicKey !== own.publicKey) return new Response(null, { status: 400 })

  try {
    const res = await fetch(own.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-sentry-envelope' }, body })
    const retryAfter = res.headers.get('retry-after')
    return new Response(null, { status: res.status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
  } catch {
    return new Response(null, { status: 502 })
  }
}
