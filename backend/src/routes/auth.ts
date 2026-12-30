import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { hash, compare } from 'bcryptjs'
import type { Env } from '../types/bindings'
import type { Role } from '../types/auth'
import type { UserRow } from '../types/db'
import { loginSchema, signupSchema, apiResponse, AppError, zv } from '../types/api'
import { findInvitationByTokenHash, invitationProblem } from '../db/queries/invitations'
import { followNewAddressStatement, queueEmailStatement } from '../db/queries/email'
import { auditEvent, type When } from '../db/queries/audit'
import { disarmAll } from '../db/queries/sessions'
import { SESSION_ENDED, liveActor } from '../services/team/members'
import {
  signToken,
  authMiddleware,
  generateRefreshToken,
  hashToken,
  buildRefreshCookie,
  clearRefreshCookie,
} from '../middleware/auth'
import {
  findUserByEmail,
  findUserById,
  toPublicUser,
} from '../db/queries/users'
import { nanoid } from 'nanoid'
import { isRole } from '../middleware/authorize'
import { signupRateLimit } from '../middleware/rate-limit'
import { reportError } from '../services/observability/report'

const router = new Hono<{ Bindings: Env }>()

// ── helpers ───────────────────────────────────────────────────────────────────

function isSecure(env: Env): boolean {
  return env.ENVIRONMENT === 'production'
}

const REMOVED_ACCOUNT = 'This account was removed from its company. Ask an admin of your company to bring it back.'

/**
 * Written only while the user is active: a removal that lands after a sign-in read the user leaves that
 * sign-in no session, which a later "bring back" would make work again (SYN-166). 403 then.
 */
async function insertRefreshToken(
  db: Env['DB'],
  userId: string,
  tokenHash: string,
  expirySeconds: number
): Promise<string> {
  const id = nanoid()
  const now = Math.floor(Date.now() / 1000)
  const { meta } = await db
    .prepare(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
       SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND status = 'active')`
    )
    .bind(id, userId, tokenHash, now + expirySeconds, now, userId)
    .run()
  if ((meta?.changes ?? 0) === 0) throw new AppError(REMOVED_ACCOUNT, 403)
  return id
}

/**
 * Signs a new user in: access token in the body, refresh token as a cookie. Signup and accepting an invitation both end here.
 */
async function startSession(
  c: Context<{ Bindings: Env }>,
  user: { id: string; email: string; name: string; role: string; company_id: string },
): Promise<string> {
  const accessExpiry = parseInt(c.env.JWT_EXPIRY_SECONDS, 10)
  const accessToken = await signToken(
    { sub: user.id, email: user.email, name: user.name, role: user.role as Role, company_id: user.company_id },
    c.env.JWT_SECRET,
    accessExpiry
  )

  const refreshExpiry = parseInt(c.env.REFRESH_TOKEN_EXPIRY_SECONDS, 10)
  const refreshToken = generateRefreshToken()
  await insertRefreshToken(c.env.DB, user.id, await hashToken(refreshToken), refreshExpiry)

  const secure = isSecure(c.env)
  c.header('Set-Cookie', buildRefreshCookie(refreshToken, refreshExpiry, secure), { append: true })
  return accessToken
}

// ── POST /api/auth/signup ─────────────────────────────────────────────────────

router.post('/signup', signupRateLimit, zValidator('json', signupSchema), async (c) => {
  const { email, password, name, company_name } = c.req.valid('json')
  const normalizedEmail = email.trim().toLowerCase()

  // Check if email already taken
  const existing = await findUserByEmail(c.env.DB, normalizedEmail)
  if (existing) {
    throw new AppError('Email already registered', 409)
  }

  // Generate IDs and hash before batch
  const companyId = nanoid()
  const userId = nanoid()
  const unsubscribeToken = nanoid(32)
  const passwordHash = await hash(password, 10)

  // Create company + user + email preferences atomically
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO companies (id, name) VALUES (?, ?)').bind(companyId, company_name),
    c.env.DB.prepare(
      'INSERT INTO users (id, company_id, email, password_hash, name, role) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(userId, companyId, normalizedEmail, passwordHash, name, 'admin'),
    c.env.DB.prepare(
      'INSERT INTO email_preferences (user_id, unsubscribe_token) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING'
    ).bind(userId, unsubscribeToken),
  ])

  const company = { id: companyId, name: company_name, plan: 'free', created_at: new Date().toISOString() }
  const user = { id: userId, company_id: companyId, email: normalizedEmail, password_hash: passwordHash, name, role: 'admin', status: 'active', removed_at: null, created_at: new Date().toISOString() }

  const accessToken = await startSession(c, user)

  return c.json(
    apiResponse({
      user: toPublicUser(user),
      company: { id: company.id, name: company.name },
      token: accessToken,
    }),
    201
  )
})

// ── Invitations (SYN-003) — public: the token in the link is the credential ──

const acceptInviteSchema = z.object({
  token: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(200),
})

/** The invitation a link points at: 404 if nobody issued it, 410 if it can no longer be used. */
async function usableInvitation(db: Env['DB'], token: string) {
  const invitation = await findInvitationByTokenHash(db, await hashToken(token))
  if (!invitation) throw new AppError('This invitation link is not valid.', 404)
  const problem = invitationProblem(invitation)
  if (problem) throw new AppError(problem, 410)
  // A stored role the product does not have (a bad row): no account is made from it.
  if (!isRole(invitation.role)) throw new AppError('This invitation can no longer be used. Ask for a new one.', 410)
  return invitation
}

// GET /api/auth/invitations/:token — what the accept page shows
router.get('/invitations/:token', async (c) => {
  const invitation = await usableInvitation(c.env.DB, c.req.param('token'))
  return c.json(apiResponse({
    email: invitation.email,
    role: invitation.role,
    company_name: invitation.company_name,
    invited_by: invitation.invited_by_name,
    expires_at: invitation.expires_at,
  }))
})

// POST /api/auth/accept-invite — create the account the invitation is for, and sign in
router.post('/accept-invite', zv('json', acceptInviteSchema), async (c) => {
  const { token, name, password } = c.req.valid('json')
  const db = c.env.DB
  const invitation = await usableInvitation(db, token)

  // One address, one account: it may have signed up elsewhere since the invitation was sent.
  if (await findUserByEmail(db, invitation.email)) {
    throw new AppError('This email address already has a Synthire account. Sign in instead.', 409)
  }

  const userId = nanoid()
  const passwordHash = await hash(password, 10)
  const now = new Date().toISOString()

  // One transaction, and every later statement depends on the first one having
  // claimed the invitation. Hashing the password above takes long enough for
  // the invitation to be withdrawn, sent again (new token) or used meanwhile:
  // the claim re-checks all of it, and when it changes no row, nothing else
  // changes a row either. Company and role come from the invitation — nothing
  // in the request can change them.
  const tokenHash = await hashToken(token)
  // The first statement claimed it: the condition of the user insert and of the audit row.
  const claimedHere: When = { sql: 'EXISTS (SELECT 1 FROM invitations WHERE id = ? AND token_hash = ? AND accepted_at = ?)', binds: [invitation.id, tokenHash, now] }
  let claimed: D1Result
  try {
    ;[claimed] = await db.batch([
      db.prepare(
        `UPDATE invitations SET accepted_at = ?
          WHERE id = ? AND token_hash = ? AND expires_at > ? AND accepted_at IS NULL AND revoked_at IS NULL`,
      ).bind(now, invitation.id, tokenHash, now),
      db.prepare(
        `INSERT INTO users (id, company_id, email, password_hash, name, role)
         SELECT ?, ?, ?, ?, ?, ? WHERE ${claimedHere.sql}`,
      ).bind(userId, invitation.company_id, invitation.email, passwordHash, name, invitation.role, ...claimedHere.binds),
      db.prepare(
        `INSERT INTO email_preferences (user_id, unsubscribe_token)
         SELECT ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?) ON CONFLICT(user_id) DO NOTHING`,
      ).bind(userId, nanoid(32), userId),
      // Interviews scheduled for this address before it had an account become theirs.
      db.prepare(
        `UPDATE interviews SET interviewer_id = ?, interviewer_email = NULL
          WHERE company_id = ? AND interviewer_id IS NULL AND lower(trim(interviewer_email)) = ?
            AND EXISTS (SELECT 1 FROM users WHERE id = ?)`,
      ).bind(userId, invitation.company_id, invitation.email, userId),
      // Who accepted (SYN-172): the new user. Never the token or its hash — the address and the role only.
      auditEvent(db, {
        companyId: invitation.company_id, actorId: userId, action: 'invitation_accepted',
        target: { type: 'invitation', id: invitation.id }, detail: { email: invitation.email, role: invitation.role },
      }, claimedHere),
    ])
  } catch (err) {
    // The address got an account between the check above and the insert.
    if (/UNIQUE constraint failed/i.test(err instanceof Error ? err.message : String(err))) {
      throw new AppError('This email address already has a Synthire account. Sign in instead.', 409)
    }
    throw err
  }

  if ((claimed.meta?.changes ?? 0) === 0) {
    // Nothing was written. Say what happened to the invitation in the meantime.
    const current = await db
      .prepare('SELECT token_hash, accepted_at, revoked_at, expires_at FROM invitations WHERE id = ?')
      .bind(invitation.id)
      .first<{ token_hash: string; accepted_at: string | null; revoked_at: string | null; expires_at: string }>()
    const reason = !current || current.token_hash !== tokenHash
      ? 'This invitation link was replaced by a newer one. Use the latest email.'
      : invitationProblem(current) ?? 'This invitation can no longer be used. Ask for a new one.'
    throw new AppError(reason, 410)
  }

  const user = { id: userId, company_id: invitation.company_id, email: invitation.email, password_hash: passwordHash, name, role: invitation.role, status: 'active', removed_at: null, created_at: now }
  const accessToken = await startSession(c, user)

  return c.json(
    apiResponse({
      user: toPublicUser(user),
      company: { id: invitation.company_id, name: invitation.company_name },
      token: accessToken,
    }),
    201
  )
})

// ── Password reset (SYN-045) — public: the token in the link is the credential ─

/** How long a reset link works. */
const RESET_EXPIRY_MINUTES = 60
/** Links one address can ask for in RESET_WINDOW_SECONDS — keeps the form from being an email cannon. */
const RESET_MAX_REQUESTS = 3
const RESET_WINDOW_SECONDS = 3600
/** One answer for every address, so the form does not say which ones have accounts. */
const RESET_REQUESTED = { message: 'If that address has an account, a link to reset its password is on the way.' }

const forgotPasswordSchema = z.object({ email: z.string().trim().email().max(254) })
const resetTokenSchema = z.object({ token: z.string().min(1).max(200) })
const resetPasswordSchema = resetTokenSchema.extend({ password: z.string().min(8).max(200) })

/** The reset a link points at: 404 if nobody issued it (or a newer link replaced it), 410 if it is spent or expired. */
async function usableReset(db: Env['DB'], token: string) {
  const row = await db
    .prepare(
      `SELECT pr.id, pr.user_id, pr.expires_at, pr.used_at, u.email
         FROM password_resets pr JOIN users u ON u.id = pr.user_id
        WHERE pr.token_hash = ? AND u.status = 'active'`,
    )
    .bind(await hashToken(token))
    .first<{ id: string; user_id: string; expires_at: string; used_at: string | null; email: string }>()
  if (!row) throw new AppError('This reset link is not valid. Ask for a new one.', 404)
  if (row.used_at) throw new AppError('This reset link has already been used. Ask for a new one.', 410)
  if (Date.parse(row.expires_at) <= Date.now()) throw new AppError('This reset link has expired. Ask for a new one.', 410)
  return row
}

// POST /api/auth/forgot-password — email a reset link, if the address has an account
router.post('/forgot-password', zv('json', forgotPasswordSchema), async (c) => {
  const email = c.req.valid('json').email.toLowerCase()
  const db = c.env.DB

  // Counted for every address, known or not, and never reported: over the
  // limit the answer is the same and nothing is sent. A KV read-then-write, so
  // a burst of parallel requests can pass a few over — it bounds, it does not meter.
  const key = `rl:reset:${email}`
  const asked = parseInt((await c.env.KV_CACHE.get(key)) ?? '0', 10) || 0
  if (asked >= RESET_MAX_REQUESTS) return c.json(apiResponse(RESET_REQUESTED))
  await c.env.KV_CACHE.put(key, String(asked + 1), { expirationTtl: RESET_WINDOW_SECONDS })

  const user = await findUserByEmail(db, email)
  if (user?.status === 'active') {
    const token = generateRefreshToken()
    const now = Date.now()
    // One link per user: a new one replaces the old, and an email for the old
    // one that has not gone out yet would carry a link that no longer works.
    // One transaction, the new email included: two requests at the same moment
    // leave one link and one email, and a failure leaves the old link working.
    await db.batch([
      db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(user.id),
      db.prepare('INSERT INTO password_resets (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .bind(nanoid(), user.id, await hashToken(token), new Date(now).toISOString(), new Date(now + RESET_EXPIRY_MINUTES * 60_000).toISOString()),
      db.prepare("DELETE FROM email_queue WHERE status = 'pending' AND email_type = 'password_reset' AND recipient_email = ?").bind(user.email),
      queueEmailStatement(db, {
        companyId: user.company_id,
        recipientEmail: user.email,
        emailType: 'password_reset',
        templateData: {
          resetUrl: `${c.env.FRONTEND_ORIGIN.replace(/\/+$/, '')}/reset-password/${token}`,
          name: user.name,
          expiresInMinutes: RESET_EXPIRY_MINUTES,
        },
      }),
    ])
  }

  return c.json(apiResponse(RESET_REQUESTED))
})

// POST /api/auth/reset-password/check — what the reset page shows before a password is typed.
// The token travels in the body, not the path, so it never reaches the request log.
router.post('/reset-password/check', zv('json', resetTokenSchema), async (c) => {
  const reset = await usableReset(c.env.DB, c.req.valid('json').token)
  return c.json(apiResponse({ email: reset.email }))
})

// POST /api/auth/reset-password — set the new password and sign every session out
router.post('/reset-password', zv('json', resetPasswordSchema), async (c) => {
  const { token, password } = c.req.valid('json')
  const db = c.env.DB
  const reset = await usableReset(db, token)

  const passwordHash = await hash(password, 10)
  const now = new Date()
  // One transaction, and the two later statements depend on the first one
  // having claimed the link. Hashing above takes long enough for the link to
  // be used, replaced or to expire meanwhile: the claim re-checks all of it.
  // The claim is a value of this request alone — a timestamp could be shared by
  // two requests in the same millisecond, and both would then change the password.
  const claim = nanoid()
  const claimedBy = 'EXISTS (SELECT 1 FROM password_resets WHERE id = ? AND claim = ?)'
  const [claimed] = await db.batch([
    db.prepare("UPDATE password_resets SET used_at = ?, claim = ? WHERE id = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND status = 'active')")
      .bind(now.toISOString(), claim, reset.id, await hashToken(token), now.toISOString(), reset.user_id),
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ? AND ${claimedBy}`).bind(passwordHash, reset.user_id, reset.id, claim),
    // Whoever knew the old password — or held a session — is signed out: every
    // refresh token that exists now. A /refresh already past its lookup issues
    // nothing: its rotation is conditional on its own revocation (SYN-049).
    // Replaced tokens are disarmed too: one stolen before the reset cannot sign
    // out the sessions started after it.
    disarmAll(db, reset.user_id, Math.floor(now.getTime() / 1000), { sql: claimedBy, binds: [reset.id, claim] }),

    // A pending address change was asked for with the old password: it goes too.
    db.prepare(`DELETE FROM email_changes WHERE user_id = ? AND ${claimedBy}`).bind(reset.user_id, reset.id, claim),
  ])

  if ((claimed.meta?.changes ?? 0) === 0) {
    throw new AppError('This reset link can no longer be used. Ask for a new one.', 410)
  }

  return c.json(apiResponse({ message: 'Your password has been changed. Sign in with the new one.' }))
})

// ── POST /api/auth/login ──────────────────────────────────────────────────────

router.post('/login', zValidator('json', loginSchema), async (c) => {
  const { email, password } = c.req.valid('json')

  // Per-email brute-force limiting. Deliberately has NO kill switch: this is a
  // security control, not a Cloudflare quota guard. Thresholds are tunable so
  // they can be tightened or loosened without a code change.
  const maxAttempts = parseInt(c.env.LOGIN_MAX_ATTEMPTS ?? '5', 10)
  const attemptWindow = parseInt(c.env.LOGIN_ATTEMPT_WINDOW_SECONDS ?? '60', 10)
  const emailNorm = email.trim().toLowerCase()
  const rlKey = `rl:login:${emailNorm}`
  const rlRaw = await c.env.KV_CACHE.get(rlKey)
  const attempts = rlRaw ? parseInt(rlRaw, 10) : 0
  if (attempts >= maxAttempts) {
    throw new AppError(
      `Too many login attempts. Please try again in ${Math.ceil(attemptWindow / 60)} minute(s).`,
      429,
    )
  }

  const user = await findUserByEmail(c.env.DB, emailNorm)
  if (!user) {
    await c.env.KV_CACHE.put(rlKey, String(attempts + 1), { expirationTtl: attemptWindow })
    throw new AppError('Invalid email or password', 401)
  }

  const passwordMatch = await compare(password, user.password_hash)
  if (!passwordMatch) {
    await c.env.KV_CACHE.put(rlKey, String(attempts + 1), { expirationTtl: attemptWindow })
    throw new AppError('Invalid email or password', 401)
  }

  // The right password of a removed account: told why, and no session. The counter is left as it is.
  if (user.status !== 'active') {
    throw new AppError(REMOVED_ACCOUNT, 403)
  }

  await c.env.KV_CACHE.delete(rlKey)

  // Issue access token
  const accessExpiry = parseInt(c.env.JWT_EXPIRY_SECONDS, 10)
  const accessToken = await signToken(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role as Role,
      company_id: user.company_id,
    },
    c.env.JWT_SECRET,
    accessExpiry
  )

  // Issue refresh token
  const refreshExpiry = parseInt(c.env.REFRESH_TOKEN_EXPIRY_SECONDS, 10)
  const refreshToken = generateRefreshToken()
  const refreshHash = await hashToken(refreshToken)
  await insertRefreshToken(c.env.DB, user.id, refreshHash, refreshExpiry)

  const secure = isSecure(c.env)
  c.header('Set-Cookie', buildRefreshCookie(refreshToken, refreshExpiry, secure), { append: true })

  return c.json(
    apiResponse({
      user: toPublicUser(user),
      token: accessToken,
    })
  )
})

// ── POST /api/auth/refresh ────────────────────────────────────────────────────

/** A replaced token presented this many seconds after its rotation is a second tab, not theft (SYN-049). */
const REUSE_GRACE_SECONDS = 30
type RefreshRow = { id: string; user_id: string; expires_at: number; revoked_at: number | null; replaced_by: string | null }

router.post('/refresh', async (c) => {
  // Extract refresh token from cookie
  const cookieHeader = c.req.header('Cookie') ?? ''
  const match = cookieHeader.match(/(?:^|;\s*)synthire_refresh=([^;]+)/)
  if (!match) {
    throw new AppError('No refresh token', 401)
  }
  const rawToken = match[1]
  const tokenHash = await hashToken(rawToken)

  const now = Math.floor(Date.now() / 1000)
  const db = c.env.DB

  const row = await db
    .prepare('SELECT id, user_id, expires_at, revoked_at, replaced_by FROM refresh_tokens WHERE token_hash = ? LIMIT 1')
    .bind(tokenHash)
    .first<RefreshRow>()
  if (!row || row.expires_at <= now) {
    throw new AppError('Invalid or expired refresh token', 401)
  }

  const user = await findUserById(db, row.user_id)
  if (!user) {
    throw new AppError('User not found', 401)
  }
  if (user.status !== 'active') {
    throw new AppError('Invalid or expired refresh token', 401)
  }

  // Rotation (SYN-049): one batch, and the new token is inserted only if this
  // request is the one that revoked the old token. Two refreshes of one token,
  // or a refresh racing a sign-out or a password reset, issue at most one.
  const refreshExpiry = parseInt(c.env.REFRESH_TOKEN_EXPIRY_SECONDS, 10)
  let newRefreshToken: string | null = null
  let replaced = row
  if (row.revoked_at === null) {
    const token = generateRefreshToken()
    const newId = nanoid()
    const [claimed] = await db.batch([
      db.prepare('UPDATE refresh_tokens SET revoked_at = ?, replaced_by = ? WHERE id = ? AND revoked_at IS NULL')
        .bind(now, newId, row.id),
      db.prepare(`INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
                  SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM refresh_tokens WHERE id = ? AND replaced_by = ?)`)
        .bind(newId, user.id, await hashToken(token), now + refreshExpiry, now, row.id, newId),
    ])
    if ((claimed.meta?.changes ?? 0) > 0) {
      newRefreshToken = token
    } else {
      replaced = (await db.prepare('SELECT id, user_id, expires_at, revoked_at, replaced_by FROM refresh_tokens WHERE id = ?')
        .bind(row.id).first<RefreshRow>()) ?? row
    }
  }

  if (newRefreshToken === null) {
    // Revoked by a sign-out or a password reset: an ordinary refusal.
    if (!replaced.replaced_by || replaced.revoked_at === null) {
      throw new AppError('Invalid or expired refresh token', 401)
    }
    if (now - replaced.revoked_at > REUSE_GRACE_SECONDS) {
      // A token that was replaced a while ago is back: either it was stolen and
      // the thief or the user is now using a copy. Sign every session out, and
      // disarm the user's replaced tokens, so one old token cannot sign the
      // user out again and again: the next replay is an ordinary 401.
      const { meta } = await disarmAll(db, user.id, now).run()
      if ((meta?.changes ?? 0) > 0) {
        const err = new Error('A refresh token was used again after it was replaced: every session of the user was signed out')
        err.name = 'RefreshTokenReuse'
        reportError(c.env, c.executionCtx, err, {
          where: 'fetch',
          requestId: c.get('requestId' as never) as string | undefined,
          method: c.req.method,
          path: c.req.path,
          userId: user.id,
          companyId: user.company_id,
        })
      }
      throw new AppError('Invalid or expired refresh token', 401)
    }
    // Replaced moments ago: another tab of the same browser refreshed first and
    // its answer set the new cookie. Give this one an access token only — and
    // only while the replacement is still live.
    const successor = await db.prepare('SELECT 1 AS live FROM refresh_tokens WHERE id = ? AND revoked_at IS NULL AND expires_at > ?')
      .bind(replaced.replaced_by, now).first()
    if (!successor) {
      throw new AppError('Invalid or expired refresh token', 401)
    }
  }

  // Issue new access token
  const accessExpiry = parseInt(c.env.JWT_EXPIRY_SECONDS, 10)
  const accessToken = await signToken(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role as Role,
      company_id: user.company_id,
    },
    c.env.JWT_SECRET,
    accessExpiry
  )

  const secure = isSecure(c.env)
  if (newRefreshToken) {
    c.header('Set-Cookie', buildRefreshCookie(newRefreshToken, refreshExpiry, secure), { append: true })
  }

  // The access token is in the body only: the client stores it for the
  // Authorization header, the API's only credential (SYN-068).
  return c.json(apiResponse({ user: toPublicUser(user), token: accessToken }))
})

// ── POST /api/auth/logout ─────────────────────────────────────────────────────

router.post('/logout', async (c) => {
  const cookieHeader = c.req.header('Cookie') ?? ''
  const match = cookieHeader.match(/(?:^|;\s*)synthire_refresh=([^;]+)/)

  if (match) {
    const tokenHash = await hashToken(match[1])
    const now = Math.floor(Date.now() / 1000)
    // Best-effort revocation — ignore if token not found
    await c.env.DB
      .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .bind(now, tokenHash)
      .run()
  }

  const secure = isSecure(c.env)
  c.header('Set-Cookie', clearRefreshCookie(secure), { append: true })

  return c.json(apiResponse({ message: 'Logged out successfully' }))
})

// ── GET /api/auth/me ──────────────────────────────────────────────────────────

// After the token, before any validator: a removed user is refused with 401 whatever the body (P5).
const liveSelf: MiddlewareHandler = async (c, next) => {
  c.set('actor', await liveActor(c.env.DB, c.get('user')))
  await next()
}
router.use('/me', authMiddleware, liveSelf)

router.get('/me', async (c) => {
  return c.json(apiResponse(toPublicUser(c.get('actor'))))
})

// ── Own account (SYN-091) ─────────────────────────────────────────────────────

// PATCH /api/auth/me — change one's own name. Nothing else in the body is read.
const renameSchema = z.object({ name: z.string().trim().min(1).max(100) })

router.patch('/me', zv('json', renameSchema), async (c) => {
  const { sub } = c.get('user')
  const { name } = c.req.valid('json')
  // One statement, no second read: the answer is the row as the update left it, so a role or address changed meanwhile is not stale.
  const row = await c.env.DB.prepare("UPDATE users SET name = ? WHERE id = ? AND status = 'active' RETURNING *").bind(name, sub).first<UserRow>()
  if (!row) throw new AppError(SESSION_ENDED, 401)
  return c.json(apiResponse(toPublicUser(row)))
})

/** How long a link to confirm a new address works. */
const EMAIL_CHANGE_EXPIRY_MINUTES = 60
/** Requests one user can make in EMAIL_CHANGE_WINDOW_SECONDS: each one emails an address they chose. */
const EMAIL_CHANGE_MAX_REQUESTS = 5
const EMAIL_CHANGE_WINDOW_SECONDS = 3600

const emailChangeSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(1).max(200) })

// POST /api/auth/email-change — email a confirmation link to the new address.
// The address changes only when that link is opened (…/confirm). The current
// password is asked for: a session left open must not be enough to take the account.
router.use('/email-change', authMiddleware, liveSelf)
router.post('/email-change', zv('json', emailChangeSchema), async (c) => {
  const { email, password } = c.req.valid('json')
  const db = c.env.DB
  const user = c.get('actor')

  // A KV read-then-write, as for the reset link: it bounds, it does not meter.
  // Counted before the password check: every try counts, so a held session
  // cannot guess the password, or probe which addresses have an account.
  const key = `rl:email-change:${user.id}`
  const asked = parseInt((await c.env.KV_CACHE.get(key)) ?? '0', 10) || 0
  if (asked >= EMAIL_CHANGE_MAX_REQUESTS) throw new AppError('Too many requests to change your address. Try again in an hour.', 429)
  await c.env.KV_CACHE.put(key, String(asked + 1), { expirationTtl: EMAIL_CHANGE_WINDOW_SECONDS })

  // Not 401: the client would take that for an expired session and refresh it.
  if (!(await compare(password, user.password_hash))) throw new AppError('The password is not correct.', 403)
  if (email === user.email) {
    throw new z.ZodError([{ code: 'custom', path: ['email'], message: 'This is already your address.' }])
  }
  if (await findUserByEmail(db, email)) throw new AppError('That address already has a Synthire account.', 409)

  const token = generateRefreshToken()
  const now = Date.now()
  // One link per user, as for a password reset: a new one replaces the old,
  // with its unsent email, in one transaction.
  await db.batch([
    db.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(user.id),
    db.prepare("DELETE FROM email_queue WHERE status = 'pending' AND email_type = 'email_change' AND json_valid(template_data) AND json_extract(template_data, '$.userId') = ?").bind(user.id),
    db.prepare('INSERT INTO email_changes (id, user_id, new_email, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(nanoid(), user.id, email, await hashToken(token), new Date(now).toISOString(), new Date(now + EMAIL_CHANGE_EXPIRY_MINUTES * 60_000).toISOString()),
    queueEmailStatement(db, {
      companyId: user.company_id,
      recipientEmail: email,
      emailType: 'email_change',
      templateData: {
        confirmUrl: `${c.env.FRONTEND_ORIGIN.replace(/\/+$/, '')}/confirm-email/${token}`,
        name: user.name,
        newEmail: email,
        expiresInMinutes: EMAIL_CHANGE_EXPIRY_MINUTES,
        userId: user.id,
      },
    }),
  ])

  return c.json(apiResponse({ message: `A link is on its way to ${email}. Your address changes when you open it.` }))
})

// POST /api/auth/email-change/confirm — public: the token in the link is the credential.
// It travels in the body, not the path, so it never reaches the request log.
router.post('/email-change/confirm', zv('json', resetTokenSchema), async (c) => {
  const db = c.env.DB
  const tokenHash = await hashToken(c.req.valid('json').token)
  const row = await db
    .prepare(
      `SELECT ec.id, ec.user_id, ec.new_email, ec.expires_at, ec.used_at, u.email, u.name, u.company_id
         FROM email_changes ec JOIN users u ON u.id = ec.user_id
        WHERE ec.token_hash = ? AND u.status = 'active'`,
    )
    .bind(tokenHash)
    .first<{ id: string; user_id: string; new_email: string; expires_at: string; used_at: string | null; email: string; name: string; company_id: string }>()
  if (!row) throw new AppError('This link is not valid. Ask for a new one from your account page.', 404)
  if (row.used_at) throw new AppError('This link has already been used.', 410)
  if (Date.parse(row.expires_at) <= Date.now()) throw new AppError('This link has expired. Ask for a new one from your account page.', 410)

  // One transaction: the claim re-checks the link, and the address change and
  // the notice depend on it. An address taken meanwhile fails the unique index
  // and rolls all of it back, so the link still works once the address is free.
  const now = new Date().toISOString()
  const claim = nanoid()
  const claimedBy = 'EXISTS (SELECT 1 FROM email_changes WHERE id = ? AND claim = ?)'
  let claimed: D1Result
  try {
    ;[claimed] = await db.batch([
      db.prepare("UPDATE email_changes SET used_at = ?, claim = ? WHERE id = ? AND used_at IS NULL AND expires_at > ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND status = 'active')").bind(now, claim, row.id, now, row.user_id),
      db.prepare(`UPDATE users SET email = ? WHERE id = ? AND ${claimedBy}`).bind(row.new_email, row.user_id, row.id, claim),
      // Their unsent interview emails as the interviewer would be skipped at the old address when due (SYN-166).
      followNewAddressStatement(db, { companyId: row.company_id, from: row.email, to: row.new_email }, { sql: claimedBy, binds: [row.id, claim] }),
      queueEmailStatement(db, { companyId: row.company_id, recipientEmail: row.email, emailType: 'email_changed', templateData: { name: row.name, newEmail: row.new_email }, scheduledFor: new Date(now) },
        { sql: claimedBy, binds: [row.id, claim] }),
    ])
  } catch (err) {
    if (String(err).includes('UNIQUE')) throw new AppError('That address now belongs to another Synthire account.', 409)
    throw err
  }
  if ((claimed.meta?.changes ?? 0) === 0) throw new AppError('This link has already been used.', 410)

  return c.json(apiResponse({ email: row.new_email }))
})

export default router
