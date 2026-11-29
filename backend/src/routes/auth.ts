import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { hash, compare } from 'bcryptjs'
import type { Env } from '../types/bindings'
import { loginSchema, signupSchema, apiResponse, AppError, zv } from '../types/api'
import { findInvitationByTokenHash, invitationProblem } from '../db/queries/invitations'
import {
  signToken,
  authMiddleware,
  generateRefreshToken,
  hashToken,
  buildAccessCookie,
  buildRefreshCookie,
  clearAccessCookie,
  clearRefreshCookie,
} from '../middleware/auth'
import {
  findUserByEmail,
  findUserById,
  toPublicUser,
} from '../db/queries/users'
import { nanoid } from 'nanoid'

const router = new Hono<{ Bindings: Env }>()

// ── helpers ───────────────────────────────────────────────────────────────────

function isSecure(env: Env): boolean {
  return env.ENVIRONMENT === 'production'
}

async function insertRefreshToken(
  db: Env['DB'],
  userId: string,
  tokenHash: string,
  expirySeconds: number
): Promise<string> {
  const id = nanoid()
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    .bind(id, userId, tokenHash, now + expirySeconds, now)
    .run()
  return id
}

/**
 * Signs a new user in: access token in the body and as a cookie, refresh token
 * as a cookie. Signup and accepting an invitation both end here.
 */
async function startSession(
  c: Context<{ Bindings: Env }>,
  user: { id: string; email: string; name: string; role: string; company_id: string },
): Promise<string> {
  const accessExpiry = parseInt(c.env.JWT_EXPIRY_SECONDS, 10)
  const accessToken = await signToken(
    { sub: user.id, email: user.email, name: user.name, role: user.role as 'recruiter' | 'interviewer' | 'admin', company_id: user.company_id },
    c.env.JWT_SECRET,
    accessExpiry
  )

  const refreshExpiry = parseInt(c.env.REFRESH_TOKEN_EXPIRY_SECONDS, 10)
  const refreshToken = generateRefreshToken()
  await insertRefreshToken(c.env.DB, user.id, await hashToken(refreshToken), refreshExpiry)

  const secure = isSecure(c.env)
  c.header('Set-Cookie', buildAccessCookie(accessToken, accessExpiry, secure), { append: true })
  c.header('Set-Cookie', buildRefreshCookie(refreshToken, refreshExpiry, secure), { append: true })
  return accessToken
}

// ── POST /api/auth/signup ─────────────────────────────────────────────────────

router.post('/signup', zValidator('json', signupSchema), async (c) => {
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
    ).bind(userId, companyId, normalizedEmail, passwordHash, name, 'recruiter'),
    c.env.DB.prepare(
      'INSERT INTO email_preferences (user_id, unsubscribe_token) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING'
    ).bind(userId, unsubscribeToken),
  ])

  const company = { id: companyId, name: company_name, plan: 'free', created_at: new Date().toISOString() }
  const user = { id: userId, company_id: companyId, email: normalizedEmail, password_hash: passwordHash, name, role: 'recruiter', created_at: new Date().toISOString() }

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
  let claimed: D1Result
  try {
    ;[claimed] = await db.batch([
      db.prepare(
        `UPDATE invitations SET accepted_at = ?
          WHERE id = ? AND token_hash = ? AND expires_at > ? AND accepted_at IS NULL AND revoked_at IS NULL`,
      ).bind(now, invitation.id, tokenHash, now),
      db.prepare(
        `INSERT INTO users (id, company_id, email, password_hash, name, role)
         SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM invitations WHERE id = ? AND token_hash = ? AND accepted_at = ?)`,
      ).bind(userId, invitation.company_id, invitation.email, passwordHash, name, invitation.role, invitation.id, tokenHash, now),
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

  const user = { id: userId, company_id: invitation.company_id, email: invitation.email, password_hash: passwordHash, name, role: invitation.role, created_at: now }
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

  await c.env.KV_CACHE.delete(rlKey)

  // Issue access token
  const accessExpiry = parseInt(c.env.JWT_EXPIRY_SECONDS, 10)
  const accessToken = await signToken(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role as 'recruiter' | 'interviewer' | 'admin',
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
  c.header('Set-Cookie', buildAccessCookie(accessToken, accessExpiry, secure), { append: true })
  c.header('Set-Cookie', buildRefreshCookie(refreshToken, refreshExpiry, secure), { append: true })

  return c.json(
    apiResponse({
      user: toPublicUser(user),
      token: accessToken,
    })
  )
})

// ── POST /api/auth/refresh ────────────────────────────────────────────────────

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

  // Look up token in DB
  const row = await c.env.DB
    .prepare(
      'SELECT * FROM refresh_tokens WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ? LIMIT 1'
    )
    .bind(tokenHash, now)
    .first<{ id: string; user_id: string; expires_at: number }>()

  if (!row) {
    throw new AppError('Invalid or expired refresh token', 401)
  }

  const user = await findUserById(c.env.DB, row.user_id)
  if (!user) {
    throw new AppError('User not found', 401)
  }

  // Revoke old refresh token
  await c.env.DB
    .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?')
    .bind(now, row.id)
    .run()

  // Issue new access token
  const accessExpiry = parseInt(c.env.JWT_EXPIRY_SECONDS, 10)
  const accessToken = await signToken(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role as 'recruiter' | 'interviewer' | 'admin',
      company_id: user.company_id,
    },
    c.env.JWT_SECRET,
    accessExpiry
  )

  // Issue new refresh token (rotation)
  const refreshExpiry = parseInt(c.env.REFRESH_TOKEN_EXPIRY_SECONDS, 10)
  const newRefreshToken = generateRefreshToken()
  const newRefreshHash = await hashToken(newRefreshToken)
  await insertRefreshToken(c.env.DB, user.id, newRefreshHash, refreshExpiry)

  const secure = isSecure(c.env)
  c.header('Set-Cookie', buildAccessCookie(accessToken, accessExpiry, secure), { append: true })
  c.header('Set-Cookie', buildRefreshCookie(newRefreshToken, refreshExpiry, secure), { append: true })

  // Return the access token in the BODY as well as the cookie. The client
  // stores it for the Authorization header; relying on the cookie alone breaks
  // whenever the browser will not keep it (cross-origin dev, or a SameSite
  // policy change), which leaves an expired session with no way to recover.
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
  c.header('Set-Cookie', clearAccessCookie(secure), { append: true })
  c.header('Set-Cookie', clearRefreshCookie(secure), { append: true })

  return c.json(apiResponse({ message: 'Logged out successfully' }))
})

// ── GET /api/auth/me ──────────────────────────────────────────────────────────

router.use('/me', authMiddleware)

router.get('/me', async (c) => {
  const jwtPayload = c.get('user')  // set by authMiddleware
  const user = await findUserById(c.env.DB, jwtPayload.sub)
  if (!user) {
    throw new AppError('User not found', 404)
  }
  return c.json(apiResponse(toPublicUser(user)))
})

export default router
