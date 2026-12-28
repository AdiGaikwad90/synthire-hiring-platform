import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { Env } from '../types/bindings'
import { AppError, apiResponse, zv } from '../types/api'
import { ROLES } from '../types/auth'
import { authMiddleware } from '../middleware/auth'
import { canInvite, invitableRoles, requirePermission } from '../middleware/authorize'
import { inviteNeeds, rolesWith, type Permission } from '../middleware/permissions'
import { callerHolds, findPendingInvitation, listPendingInvitations, revokeInvitationStatement, stillPending, toPublicInvitation } from '../db/queries/invitations'
import { listMembers } from '../db/queries/team'
import { auditEvent } from '../db/queries/audit'
import { ACCESS_CHANGED, dropUnsentInviteEmails, inviteToTeam } from '../services/team/invite'
import { changeRole, liveActor, removeMember, restoreMember } from '../services/team/members'

/** Who is in the company, and who has been invited to it (SYN-003). Recruiter and admin only. */
const router = new Hono<{ Bindings: Env }>()

router.use('*', authMiddleware)
// The floor of the router, after authMiddleware: the caller's ROW decides, not the token (P1).
// A new route, and a path that is not one, is refused to a role without team.read. A route that
// needs more asks for it too, first on the route (`needs`), on the same stored role.
router.use('*', async (c, next) => {
  const actor = await liveActor(c.env.DB, c.get('user'))
  c.set('actor', actor)
  requirePermission({ role: actor.role }, 'team.read')
  await next()
})
const WITHDRAW_REFUSED = 'Only an admin can withdraw an invitation for a recruiter or an admin.'
const needs = (permission: Permission): MiddlewareHandler => async (c, next) => {
  requirePermission({ role: c.get('actor').role }, permission)
  await next()
}

const inviteSchema = z.object({
  // No whitespace inside: a line break in an address is a header-injection attempt, not a typo.
  email: z.string().trim().toLowerCase().max(254).email().regex(/^\S+$/),
  role: z.enum(ROLES).default('interviewer'),
})

// GET /api/team — members and pending invitations
router.get('/', async (c) => {
  const actor = c.get('actor')
  return c.json(apiResponse({
    members: await listMembers(c.env.DB, actor.company_id),
    invitations: await listPendingInvitations(c.env.DB, actor.company_id),
    you: actor.id,
  }))
})

// POST /api/team/invitations — invite by email, with a role (again = a new link)
router.post('/invitations', needs('team.invite_interviewer'), zv('json', inviteSchema), async (c) => {
  const actor = c.get('actor')
  const { email, role } = c.req.valid('json')
  const company = await c.env.DB.prepare('SELECT name FROM companies WHERE id = ?').bind(actor.company_id).first<{ name: string }>()

  const invitation = await inviteToTeam(c.env.DB, {
    companyId: actor.company_id,
    companyName: company?.name ?? 'Synthire',
    email,
    role,
    invitedBy: { id: actor.id, name: actor.name, role: actor.role },
    frontendUrl: c.env.FRONTEND_ORIGIN,
  })
  return c.json(apiResponse(toPublicInvitation({ ...invitation, invited_by_name: actor.name })), 201)
})

// DELETE /api/team/invitations/:id — withdraw a pending invitation; its link stops working
router.delete('/invitations/:id', needs('team.invite_interviewer'), async (c) => {
  const actor = c.get('actor')
  const id = c.req.param('id')
  const db = c.env.DB
  const invitation = await findPendingInvitation(db, id, actor.company_id)
  if (!invitation) throw new AppError('Invitation not found', 404)
  if (!canInvite(actor, invitation.role)) throw new AppError(WITHDRAW_REFUSED, 403)
  // The row only while it is still pending, so of two withdrawals at once only the one that withdraws it has a row (SYN-172).
  // Both statements also hold only while the role is one the caller may handle (P3), so a role
  // that an admin changed after the read above stops the withdrawal instead of being withdrawn.
  const handle = invitableRoles(actor)
  // And only while the caller's own row still holds what this invitation needs (P2): a demotion that lands first stops it.
  const caller = callerHolds(actor.id, actor.company_id, rolesWith(inviteNeeds(invitation.role)))
  const [, revoked] = await db.batch([
    auditEvent(db, {
      companyId: actor.company_id, actorId: actor.id, action: 'invitation_withdrawn', target: { type: 'invitation', id }, detail: { email: invitation.email },
    }, stillPending(id, actor.company_id, handle, caller)),
    revokeInvitationStatement(db, id, actor.company_id, new Date().toISOString(), handle, caller),
  ])
  if ((revoked.meta?.changes ?? 0) === 0) {
    const now = await findPendingInvitation(db, id, actor.company_id)
    if (now && !canInvite(actor, now.role)) throw new AppError(WITHDRAW_REFUSED, 403)
    if (now) throw new AppError(ACCESS_CHANGED, 409)
    throw new AppError('Invitation not found', 404)
  }
  await dropUnsentInviteEmails(db, id)
  return c.json(apiResponse({ revoked: true, id }))
})

// PATCH /api/team/members/:id — an admin changes a member's role (SYN-166)
router.patch('/members/:id', needs('team.manage'), zv('json', z.object({ role: z.enum(ROLES) })), async (c) => {
  const member = await changeRole(c.env.DB, c.get('actor'), c.req.param('id'), c.req.valid('json').role)
  return c.json(apiResponse(member))
})

// POST /api/team/members/:id/remove — an admin removes a member; their access ends with it (SYN-166)
router.post('/members/:id/remove', needs('team.manage'), async (c) => {
  return c.json(apiResponse(await removeMember(c.env.DB, c.get('actor'), c.req.param('id'))))
})

// POST /api/team/members/:id/restore — an admin brings a removed member back (SYN-166)
router.post('/members/:id/restore', needs('team.manage'), async (c) => {
  return c.json(apiResponse(await restoreMember(c.env.DB, c.get('actor'), c.req.param('id'), `${c.env.FRONTEND_ORIGIN}/login`)))
})

export default router
