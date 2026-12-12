import { Hono } from 'hono'
import type { Env } from '../types/bindings'
import { d1NeuronLedger } from '../db/queries/ai-usage'
import { buildNeuronLimitConfig } from '../services/budget/neurons'
import { utcDay } from '../services/budget/quotas'

const router = new Hono<{ Bindings: Env }>()

router.get('/', async (c) => {
  const checks: Record<string, boolean> = {
    db: false,
    kv: false,
  }
  // SYN-057: the D1 round trip, and today's Neurons of every company together
  // against the service-wide limit — totals only, D1 reads only, no KV write.
  let dbMs: number | null = null
  let neurons: { used: number; limit: number } | null = null

  try {
    const start = Date.now()
    await c.env.DB.prepare('SELECT 1').first()
    dbMs = Date.now() - start
    checks.db = true
  } catch {
    // DB unavailable
  }

  if (checks.db) {
    try {
      const { total } = await d1NeuronLedger(c.env.DB).read(utcDay(), '')
      neurons = { used: total, limit: buildNeuronLimitConfig(c.env).dailyLimit }
    } catch {
      // usage unknown; the DB check above decides health
    }
  }

  try {
    await c.env.KV_CACHE.get('_health_ping')
    checks.kv = true
  } catch {
    // KV unavailable
  }

  const healthy = Object.values(checks).every(Boolean)
  return c.json({
    ok: healthy,
    checks,
    db_ms: dbMs,
    neurons,
    uptime: Date.now(),
    version: '1.0.0',
  }, healthy ? 200 : 503)
})

export default router
