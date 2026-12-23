import { Hono } from 'hono'
import { corsMiddleware } from './middleware/cors'
import { errorHandler } from './middleware/error'
import { loggerMiddleware } from './middleware/logger'
import { rateLimitMiddleware } from './middleware/rate-limit'
import type { Env } from './types/bindings'
import { processEmailQueue } from './services/email/queue'
import { failStaleProcessing, STALE_PROCESSING_MINUTES, QUEUED_STALE_HOURS } from './db/queries/candidates'
import { handleResumeQueue, handleDeadLetters } from './queue/handler'
import { meterD1, meterKV, newTally } from './services/budget/meters'
import { flushUsage } from './services/budget/quotas'
import { quotaMiddleware } from './middleware/quota'

// Route imports (implemented in later phases)
import authRoutes from './routes/auth'
import jobRoutes from './routes/jobs'
import candidateRoutes from './routes/candidates'
import interviewRoutes from './routes/interviews'
import interviewTypeRoutes from './routes/interview-types'
import analyticsRoutes from './routes/analytics'
import emailRoutes from './routes/email'
import teamRoutes from './routes/team'
import auditRoutes from './routes/audit'
import healthRoutes from './routes/health'
import { reportError } from './services/observability/report'

// Exported for tests only (route-coverage check in role-scoping.test.ts); the
// Worker entry point is the default export below.
export const app = new Hono<{ Bindings: Env }>()

// Global middleware
app.use('*', loggerMiddleware)
app.use('*', corsMiddleware)
app.use('/api/*', rateLimitMiddleware)
app.use('/api/*', quotaMiddleware)
app.onError(errorHandler)

// Public routes
app.route('/api/auth', authRoutes)

// Protected routes — authMiddleware is registered INSIDE each route file
// (Hono's `path/*` matcher does not match the exact `path`, which silently
// bypassed auth on list endpoints like GET /api/candidates. Per-router
// registration via `router.use('*', authMiddleware)` is path-agnostic.)
app.route('/api/jobs', jobRoutes)
app.route('/api/candidates', candidateRoutes)
app.route('/api/interviews', interviewRoutes)
app.route('/api/interview-types', interviewTypeRoutes)
app.route('/api/analytics', analyticsRoutes)
app.route('/api/email', emailRoutes)
app.route('/api/team', teamRoutes)
app.route('/api/audit-log', auditRoutes)

// Health check
app.route('/health', healthRoutes)

/**
 * Wrap D1 + KV in per-request meters, run the handler, then flush one
 * aggregate row of usage. A FRESH env object is spread per request — the real
 * `env` is shared across requests in an isolate and must not be mutated.
 * The flush deliberately uses the RAW db, or it would count itself.
 */
async function fetchWithQuotaMetering(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const tally = newTally()
  const metered: Env = {
    ...env,
    DB: meterD1(env.DB, tally),
    KV_CACHE: meterKV(env.KV_CACHE, tally),
  }

  try {
    return await app.fetch(request, metered, ctx)
  } finally {
    ctx.waitUntil(flushUsage(env.DB, tally))
  }
}

// Export for Workers + Scheduled trigger
export default {
  fetch: fetchWithQuotaMetering,
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      processEmailQueue(env, ctx).catch((err) => reportError(env, ctx, err, { where: 'scheduled', extra: { task: 'processEmailQueue' } })),
    )
    ctx.waitUntil(
      failStaleProcessing(env.DB, {
        activeBeforeIso: new Date(Date.now() - STALE_PROCESSING_MINUTES * 60_000).toISOString(),
        queuedBeforeIso: new Date(Date.now() - QUEUED_STALE_HOURS * 3_600_000).toISOString(),
      })
        // Resumes that never finished: a consumer that crashed, or a message that was lost.
        .then((n) => { if (n > 0) reportError(env, ctx, new Error(`${n} resume(s) were stuck in processing and were marked failed`), { where: 'scheduled', extra: { task: 'failStaleProcessing', count: n } }) })
        .catch((err) => reportError(env, ctx, err, { where: 'scheduled', extra: { task: 'failStaleProcessing' } })),
    )
  },
  /**
   * One Worker consumes both queues; dead-letter queue names end in "-dlq".
   * D1/KV are metered the same way as fetchWithQuotaMetering: a fresh env is
   * spread per batch (never mutate the isolate-shared env), and the flush
   * uses the raw DB so it does not count itself.
   */
  async queue(batch: MessageBatch<unknown>, env: Env, ctx: ExecutionContext) {
    const tally = newTally()
    const metered: Env = {
      ...env,
      DB: meterD1(env.DB, tally),
      KV_CACHE: meterKV(env.KV_CACHE, tally),
    }
    try {
      if (batch.queue.endsWith('-dlq')) await handleDeadLetters(batch, metered, ctx)
      else await handleResumeQueue(batch, metered, ctx)
    } catch (err) {
      // The handlers settle each message themselves; anything that escapes is a bug.
      reportError(env, ctx, err, { where: 'queue', extra: { queue: batch.queue } })
      throw err
    } finally {
      ctx.waitUntil(flushUsage(env.DB, tally))
    }
  },
}
