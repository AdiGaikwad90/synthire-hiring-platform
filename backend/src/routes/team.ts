import { Hono } from 'hono'
import { z } from 'zod'
import type { Env } from '../types/bindings'
import { AppError, apiResponse, zv } from '../types/api'
import { authMiddleware } from '../middleware/auth'
import { permit } from '../middleware/authorize'
import { listPendingInvitations, revokeInvitation, toPublicInvitation } from '../db/queries/invitations'
import { dropUnsentInviteEmails, inviteToTeam } from '../services/team/invite'

/** Who is in the company, and who has been invited to it (SYN-003). Recruiter and admin only. */
const router = new Hono<{ Bindings: Env }>()

router.use('*', authMiddleware)
// Each route asks for its own permission (team.read, team.invite_interviewer), first on the route.
// A new route here needs a guard of its own: none is inherited.

const inviteSchema = z.object({
  // No whitespace inside: a line break in an address is a header-injection attempt, not a typo.
  email: z.string().trim().toLowerCase().max(254).email().regex(/^\S+$/),
})

// GET /api/team — members and pending invitations
router.get('/', permit('team.read'), async (c) => {
  const user = c.get('user')
  const members = await c.env.DB
    .prepare('SELECT id, name, email, role, created_at FROM users WHERE company_id = ? ORDER BY created_at, id')
    .bind(user.company_id)
    .all<{ id: string; name: string; email: string; role: string; created_at: string }>()
  return c.json(apiResponse({
    members: members.results,
    invitations: await listPendingInvitations(c.env.DB, user.company_id),
  }))
})

// POST /api/team/invitations — invite an interviewer by email (again = a new link)
router.post('/invitations', permit('team.invite_interviewer'), zv('json', inviteSchema), async (c) => {
  const user = c.get('user')
  const { email } = c.req.valid('json')
  const company = await c.env.DB.prepare('SELECT name FROM companies WHERE id = ?').bind(user.company_id).first<{ name: string }>()

  const invitation = await inviteToTeam(c.env.DB, {
    companyId: user.company_id,
    companyName: company?.name ?? 'Synthire',
    email,
    invitedBy: { id: user.sub, name: user.name },
    frontendUrl: c.env.FRONTEND_ORIGIN,
  })
  return c.json(apiResponse(toPublicInvitation({ ...invitation, invited_by_name: user.name })), 201)
})

// DELETE /api/team/invitations/:id — withdraw a pending invitation; its link stops working
router.delete('/invitations/:id', permit('team.invite_interviewer'), async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!(await revokeInvitation(c.env.DB, id, user.company_id))) throw new AppError('Invitation not found', 404)
  await dropUnsentInviteEmails(c.env.DB, id)
  return c.json(apiResponse({ revoked: true, id }))
})

export default router
