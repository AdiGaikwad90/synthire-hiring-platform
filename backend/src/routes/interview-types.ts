import { Hono } from 'hono'
import { zv } from '../types/api'
import type { Env } from '../types/bindings'
import { createInterviewTypeSchema, apiResponse, AppError } from '../types/api'
import {
  listInterviewTypes,
  createInterviewType,
  updateInterviewType,
  deleteInterviewType,
} from '../db/queries/interviews'
import { authMiddleware } from '../middleware/auth'
import { permit } from '../middleware/authorize'

const router = new Hono<{ Bindings: Env }>()

router.use('*', authMiddleware)
// Interview rounds are company configuration (settings.rounds). After authMiddleware:
// c.get('user') is empty before it. A new route inherits the guard.
router.use('*', permit('settings.rounds'))

// GET /api/interview-types — list all interview types for the company
router.get('/', async (c) => {
  const user = c.get('user')
  const types = await listInterviewTypes(c.env.DB, user.company_id)
  return c.json(apiResponse(types))
})

// POST /api/interview-types — create a new interview type
router.post('/', zv('json', createInterviewTypeSchema), async (c) => {
  const body = c.req.valid('json')
  const user = c.get('user')
  const interviewType = await createInterviewType(c.env.DB, user.company_id, body)
  return c.json(apiResponse(interviewType), 201)
})

// PATCH /api/interview-types/:id — partial update
router.patch('/:id', zv('json', createInterviewTypeSchema.partial()), async (c) => {
  const body = c.req.valid('json')
  const user = c.get('user')
  const interviewType = await updateInterviewType(c.env.DB, c.req.param('id'), user.company_id, body)
  if (!interviewType) {
    throw new AppError('Interview type not found', 404)
  }
  return c.json(apiResponse(interviewType))
})

// DELETE /api/interview-types/:id — delete an interview type
router.delete('/:id', async (c) => {
  const user = c.get('user')
  const deleted = await deleteInterviewType(c.env.DB, c.req.param('id'), user.company_id)
  if (!deleted) {
    throw new AppError('Interview type not found', 404)
  }
  return c.json(apiResponse({ deleted: true }))
})

export default router
