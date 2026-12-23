import { sha256Hex } from '../utils/hash'
import { createMiddleware } from 'hono/factory'
import { jwtVerify, SignJWT } from 'jose'
import { nanoid } from 'nanoid'
import type { Env } from '../types/bindings'
import type { JWTPayload } from '../types/auth'
import type { UserRow } from '../types/db'
import { AppError } from '../types/api'
import { isRole } from './authorize'

// Extend Hono context variables
declare module 'hono' {
  interface ContextVariableMap {
    user: JWTPayload
    /** The caller's own row, read on the request (P1): set by the routers that decide from it, `liveActor()`. */
    actor: UserRow
  }
}

export const ISS = 'https://api.synthire.io'
export const AUD = 'https://app.synthire.io'

export const authMiddleware = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const jwtSecret = c.env.JWT_SECRET
  if (!jwtSecret || jwtSecret.length < 32) {
    return c.json({ success: false, error: 'Server misconfiguration', data: null, timestamp: new Date().toISOString() }, 500)
  }

  // The Authorization header only (SYN-068). A cookie credential on a
  // cross-site API is what cross-site request forgery needs.
  const authHeader = c.req.header('Authorization')
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null

  if (!token) {
    throw new AppError('Missing authorization token', 401)
  }

  const secret = new TextEncoder().encode(jwtSecret)

  let payload: Awaited<ReturnType<typeof jwtVerify>>['payload']
  try {
    ;({ payload } = await jwtVerify(token, secret, {
      issuer: ISS,
      audience: AUD,
      clockTolerance: 5,
    }))
  } catch {
    throw new AppError('Invalid or expired token', 401)
  }

  // A correctly signed token for a role the product doesn't have is refused
  // here, so no route ever sees one. Guards that compared against a single
  // role used to let such a token fall through to company-wide access.
  if (!isRole(payload.role)) {
    throw new AppError('Forbidden: unsupported account role', 403)
  }
  c.set('user', payload as unknown as JWTPayload)

  await next()
})

export async function signToken(
  payload: Omit<JWTPayload, 'iat' | 'exp'>,
  secret: string,
  expirySeconds: number
): Promise<string> {
  return new SignJWT(payload as Record<string, unknown>)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer(ISS)
    .setAudience(AUD)
    .setExpirationTime(`${expirySeconds}s`)
    .sign(new TextEncoder().encode(secret))
}

export function generateRefreshToken(): string {
  return nanoid(64)
}

export function hashToken(token: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(token))
}

/**
 * SameSite=None REQUIRES Secure — browsers reject the cookie outright without
 * it. Over plain http in local dev that silently dropped every auth cookie,
 * including the refresh token, so an expired access token could never be
 * renewed. Use Lax when we cannot set Secure.
 */
function sameSitePolicy(secure: boolean): string {
  return secure ? 'SameSite=None; Secure' : 'SameSite=Lax'
}

export function buildRefreshCookie(token: string, maxAge: number, secure: boolean): string {
  return `synthire_refresh=${token}; HttpOnly; ${sameSitePolicy(secure)}; Path=/api/auth; Max-Age=${maxAge}`
}

export function clearRefreshCookie(secure: boolean): string {
  return `synthire_refresh=; HttpOnly; ${sameSitePolicy(secure)}; Path=/api/auth; Max-Age=0`
}
