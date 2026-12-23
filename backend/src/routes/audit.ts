import { Hono } from 'hono'
import { z } from 'zod'
import type { Env } from '../types/bindings'
import { paginatedResponse, zv } from '../types/api'
import { authMiddleware } from '../middleware/auth'
import { requirePermission } from '../middleware/authorize'
import { listAuditLog } from '../db/queries/audit'
import { liveActor } from '../services/team/members'

/** The company's audit log (SYN-172). Admin only (`audit.read`). */
const router = new Hono<{ Bindings: Env }>()

router.use('*', authMiddleware)
// The floor of the router, after authMiddleware: the caller's ROW decides, not the
// token (P1) — a removed admin is 401 and a demoted one 403 at once, not 15 minutes
// later. A route added here later, and a path that is not one, inherit it.
router.use('*', async (c, next) => {
  const actor = await liveActor(c.env.DB, c.get('user'))
  c.set('actor', actor)
  requirePermission({ role: actor.role }, 'audit.read')
  await next()
})

const listSchema = z.object({
  // Bounded: a page far past any list made the offset overflow, and a 500.
  page: z.coerce.number().int().positive().max(10_000).default(1),
  limit: z.coerce.number().int().positive().max(100).default(50),
})

// GET /api/audit-log — newest first
router.get('/', zv('query', listSchema), async (c) => {
  const { page, limit } = c.req.valid('query')
  const { items, total } = await listAuditLog(c.env.DB, c.get('actor').company_id, { page, limit })
  return c.json(paginatedResponse(items, total, page, limit))
})

export default router
