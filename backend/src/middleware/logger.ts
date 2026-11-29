import { createMiddleware } from 'hono/factory'
import type { Env } from '../types/bindings'

/**
 * The path as it may be logged. An invitation token travels in the path of
 * `GET /api/auth/invitations/:token` and is a credential until it is used
 * (SYN-003) — it must not land in the request log.
 */
export function loggablePath(pathname: string): string {
  // Not anchored, and tolerant of doubled slashes: a malformed path is a 404 but is logged all the same.
  return pathname.replace(/(\/auth\/+invitations\/+)[^/]+/, '$1[token]')
}

export const loggerMiddleware = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const requestId = crypto.randomUUID()
  c.set('requestId' as never, requestId)
  const start = Date.now()

  await next()

  const ms = Date.now() - start
  const user = c.get('user' as never) as { sub?: string; company_id?: string } | undefined

  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    requestId,
    method: c.req.method,
    path: loggablePath(new URL(c.req.url).pathname),
    status: c.res.status,
    ms,
    userId: user?.sub ?? null,
    companyId: user?.company_id ?? null,
  }))
})
