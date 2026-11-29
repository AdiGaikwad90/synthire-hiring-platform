import type { ErrorHandler } from 'hono'
import { ZodError } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { AppError } from '../types/api'
import type { Env } from '../types/bindings'
import { nanoid } from 'nanoid'
import { reportError, shouldReport } from '../services/observability/report'

export const errorHandler: ErrorHandler<{ Bindings: Env }> = (err, c) => {
  // Ensure CORS headers are present on error responses — middleware headers
  // are not inherited by onError responses in Hono.
  const requestOrigin = c.req.header('Origin') || ''
  const configured = c.env?.FRONTEND_ORIGIN || 'http://localhost:3000'
  const isLocalhost = /^https?:\/\/localhost(:\d+)?$/.test(requestOrigin)
  c.header('Access-Control-Allow-Origin', isLocalhost ? requestOrigin : configured)
  c.header('Vary', 'Origin')

  const timestamp = new Date().toISOString()
  // The id of this request's log line (set by the logger), so the id a user
  // quotes from an error finds the request — it used to be a second, unrelated one.
  const request_id = (c.get('requestId' as never) as string | undefined) ?? nanoid(12)

  if (shouldReport(err)) {
    const user = c.get('user' as never) as { sub?: string; company_id?: string } | undefined
    let ctx: ExecutionContext | null = null
    try { ctx = c.executionCtx as ExecutionContext } catch { /* no execution context outside a Worker request */ }
    reportError(c.env ?? {}, ctx, err, {
      where: 'fetch',
      requestId: request_id,
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      userId: user?.sub ?? null,
      companyId: user?.company_id ?? null,
    })
  }

  if (err instanceof AppError) {
    return c.json(
      {
        success: false,
        data: null,
        error: err.message,
        details: err.details ?? null,
        timestamp,
        request_id,
      },
      err.statusCode as Parameters<typeof c.json>[1]
    )
  }

  // Hono's own refusals — a body that is not JSON, for one. The caller's
  // mistake keeps its status; it used to fall through to a 500.
  if (err instanceof HTTPException) {
    return c.json(
      { success: false, data: null, error: err.message || 'Request could not be processed', timestamp, request_id },
      err.status,
    )
  }

  if (err instanceof ZodError) {
    return c.json(
      {
        success: false,
        data: null,
        error: 'Validation failed',
        details: err.flatten(),
        timestamp,
        request_id,
      },
      422
    )
  }

  return c.json(
    {
      success: false,
      data: null,
      error: 'Internal server error',
      timestamp,
      request_id,
    },
    500
  )
}
