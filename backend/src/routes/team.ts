import { Hono } from 'hono'
import { z } from 'zod'
import type { Env } from '../types/bindings'
import { AppError, apiResponse, zv } from '../types/api'
import { authMiddleware } from '../middleware/auth'
import { permit } from '../middleware/authorize'
import { findPendingInvitation, listPendingInvitations, revokeInvitationStatement, stillPending, toPublicInvitation } from '../db/queries/invitations'
import { auditEvent } from '../db/queries/audit'
import { dropUnsentInviteEmails, inviteToTeam } from '../services/team/invite'

/** Who is in the company, and who has been invited to it (SYN-003). Recruiter and admin only. */
const router = new Hono<{ Bindings: Env }>()

router.use('*', authMiddleware)
// After authMiddleware: c.get('user') is empty before it. The floor of the router: a new
// route, and a path that is not one, is refused to a role without team.read. A route that
// needs more asks for it too, first on the route (team.invite_interviewer below).
router.use('*', permit('team.read'))

const inviteSchema = z.object({
  // No whitespace inside: a line break in an address is a header-injection attempt, not a typo.
  email: z.string().trim().toLowerCase().max(254).email().regex(/^\S+$/),
})

// GET /api/team — members and pending invitations
router.get('/', async (c) => {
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
  const db = c.env.DB
  const invitation = await findPendingInvitation(db, id, user.company_id)
  if (!invitation) throw new AppError('Invitation not found', 404)
  // The row only while it is still pending, so of two withdrawals at once only the one that withdraws it has a row (SYN-172).
  const [, revoked] = await db.batch([
    auditEvent(db, {
      companyId: user.company_id, actorId: user.sub, action: 'invitation_withdrawn', target: { type: 'invitation', id }, detail: { email: invitation.email },
    }, stillPending(id, user.company_id)),
    revokeInvitationStatement(db, id, user.company_id, new Date().toISOString()),
  ])
  if ((revoked.meta?.changes ?? 0) === 0) throw new AppError('Invitation not found', 404)
  await dropUnsentInviteEmails(db, id)
  return c.json(apiResponse({ revoked: true, id }))
})

export default router
