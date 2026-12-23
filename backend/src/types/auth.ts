/** Every role the product has. Anything else in a token is refused by authMiddleware. */
export const ROLES = ['recruiter', 'interviewer', 'admin'] as const
export type Role = (typeof ROLES)[number]

/** How each role reads in prose ("as an admin"): the one place that words it. */
export const ROLE_NAME: Record<Role, string> = { admin: 'an admin', recruiter: 'a recruiter', interviewer: 'an interviewer' }

export interface JWTPayload {
  sub: string          // user.id
  email: string
  name: string
  role: Role
  company_id: string
  iat: number
  exp: number
}
