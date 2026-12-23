export type Role = 'interviewer' | 'recruiter' | 'admin'
/** The three roles, in the order a role control lists them. */
export const ROLES: readonly Role[] = ['interviewer', 'recruiter', 'admin']

/** The API's wording (`ROLE_NAME`, backend/src/types/auth.ts) — tests/permissions.test.ts compares the two. */
const ROLE_NAME: Record<Role, string> = { admin: 'an admin', recruiter: 'a recruiter', interviewer: 'an interviewer' }
/** What a role is, for a sentence ("Make Ana Ruiz an admin?"). An unknown value is given back as it is. */
export const roleName = (role: string | null | undefined): string => (role ? (Object.hasOwn(ROLE_NAME, role) ? ROLE_NAME[role as Role] : role) : '')

const ROLE_CHANGE_NOTE: Record<Role, string> = {
  admin: 'An admin can invite members with any role and change the role of every member.',
  recruiter: 'A recruiter works with every job, candidate and interview of the company, and can invite interviewers.',
  interviewer: 'An interviewer sees only the interviews assigned to them.',
}
/** What the new role allows, for the question before a role change. "" for an unknown value. */
export const roleChangeNote = (role: string): string => (Object.hasOwn(ROLE_CHANGE_NOTE, role) ? ROLE_CHANGE_NOTE[role as Role] : '')

export const ROLE_LABEL: Record<string, string> = { admin: 'Admin', recruiter: 'Recruiter', interviewer: 'Interviewer' }

/** A role's name for the screen. An unknown value is given back as it is; nothing gives "". */
export const roleLabel = (role: string | null | undefined): string => (role ? ROLE_LABEL[role] ?? role : '')

/** Display only: an interviewer's badge is quiet, any other role's is not. */
export const roleBadgeVariant = (role: string | null | undefined): 'neutral' | 'primary' =>
  role === 'interviewer' ? 'neutral' : 'primary'
