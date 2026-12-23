export const ROLE_LABEL: Record<string, string> = { admin: 'Admin', recruiter: 'Recruiter', interviewer: 'Interviewer' }

/** A role's name for the screen. An unknown value is given back as it is; nothing gives "". */
export const roleLabel = (role: string | null | undefined): string => (role ? ROLE_LABEL[role] ?? role : '')

/** Display only: an interviewer's badge is quiet, any other role's is not. */
export const roleBadgeVariant = (role: string | null | undefined): 'neutral' | 'primary' =>
  role === 'interviewer' ? 'neutral' : 'primary'
