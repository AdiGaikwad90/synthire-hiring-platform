import type { Role } from './auth'

export type EmailType =
  | 'magic_link'
  | 'resume_uploaded'
  | 'interview_scheduled'
  | 'feedback_reminder'
  | 'interview_reminder'
  | 'interview_cancelled'
  | 'interview_rescheduled'
  | 'team_invite'
  | 'password_reset'
  | 'email_change'
  | 'email_changed'
  | 'team_change'

export interface MagicLinkTemplateData {
  interviewId: string
  interviewerName: string
  candidateName: string
  jobTitle: string
  scheduledAt: string
  /** IANA zone the interview was scheduled in; null/absent → UTC. */
  timeZone?: string | null
  durationMinutes: number
  videoLink?: string
  overallScore?: number
  recruiterNotes?: string
  frontendUrl: string
}

export interface ResumeUploadedTemplateData {
  candidateId: string
  candidateName: string
  jobTitle: string
  jobId: string
  overallScore: number
  skillsScore: number
  experienceScore: number
  educationScore: number
  achievementsScore: number
  location?: string
  frontendUrl: string
}

export interface InterviewScheduledTemplateData {
  candidateName: string
  companyName: string
  jobTitle: string
  scheduledAt: string
  /** IANA zone the interview was scheduled in; null/absent → UTC. */
  timeZone?: string | null
  durationMinutes: number
  videoLink?: string
  interviewId: string
  frontendUrl: string
  /** The recruiter's own wording (plain text). Absent → the standard message. */
  candidateMessage?: string
}

export interface FeedbackReminderTemplateData {
  interviewId: string
  interviewerName: string
  candidateName: string
  jobTitle: string
  scheduledAt: string
  /** IANA zone the interview was scheduled in; null/absent → UTC. */
  timeZone?: string | null
  frontendUrl: string
}

export interface InterviewReminderTemplateData {
  interviewId: string
  recipientRole: 'interviewer' | 'candidate'
  recipientName: string
  candidateName: string
  companyName: string
  jobTitle: string
  scheduledAt: string
  /** IANA zone the interview was scheduled in; null/absent → UTC. */
  timeZone?: string | null
  durationMinutes: number
  videoLink?: string
  frontendUrl: string
}

export type TemplateData =
  | MagicLinkTemplateData
  | ResumeUploadedTemplateData
  | InterviewScheduledTemplateData
  | FeedbackReminderTemplateData
  | InterviewReminderTemplateData
  | InterviewCancelledTemplateData
  | InterviewRescheduledTemplateData
  | TeamInviteTemplateData
  | PasswordResetTemplateData
  | EmailChangeTemplateData
  | EmailChangedTemplateData
  | TeamChangeTemplateData

/** SYN-110 — a cancelled interview, told to the candidate and to the interviewer. */
export interface InterviewCancelledTemplateData {
  interviewId: string
  recipientRole: 'candidate' | 'interviewer'
  recipientName: string
  candidateName: string
  companyName: string
  jobTitle: string
  /** The time that no longer stands. */
  scheduledAt: string
  timeZone?: string | null
  frontendUrl: string
}

/** SYN-110 — an interview moved to a new time; `scheduledAt` is the new one. */
export interface InterviewRescheduledTemplateData extends InterviewCancelledTemplateData {
  previousScheduledAt: string
  durationMinutes: number
  videoLink?: string
}

/** SYN-003 — an invitation to join a company. `inviteUrl` carries the one-time token. */
export interface TeamInviteTemplateData {
  /** The invitation this email is for, so an unsent one can be dropped when its link dies. */
  invitationId: string
  inviteUrl: string
  companyName: string
  inviterName: string
  expiresInDays: number
  /** The role invited. Absent: an email queued before roles, so an interviewer. */
  roleName?: Role
  /** Set when the invitation comes from scheduling an interview with this person: what they are asked to do. */
  interview?: {
    /** The interview's id (SYN-166). Absent in an email queued before it was kept. */
    interviewId?: string
    candidateName: string; jobTitle: string; scheduledAt: string; timeZone?: string | null; durationMinutes: number
    /** What the recruiter wrote for the interviewer (SYN-071). */ notes?: string
  }
}

/** SYN-045 — a link to choose a new password. `resetUrl` carries the one-time token. */
export interface PasswordResetTemplateData {
  resetUrl: string
  name: string
  expiresInMinutes: number
}

/** SYN-091 — sent to the NEW address; `confirmUrl` carries the one-time token. */
export interface EmailChangeTemplateData {
  /** Whose link this is, so a newer request can drop this email while it is unsent. */
  userId: string
  confirmUrl: string
  name: string
  newEmail: string
  expiresInMinutes: number
}

/** SYN-091 — sent to the OLD address once the change is made. */
export interface EmailChangedTemplateData {
  name: string
  newEmail: string
}

/** SYN-166 — a change to a member of the team, told to that member. Names no candidate, job or interview. */
export interface TeamChangeTemplateData {
  change: 'role_changed' | 'removed' | 'restored'
  name: string
  companyName: string
  actorName: string
  /** For 'role_changed': the roles as they read in a sentence ("an interviewer"). */
  fromRole?: string
  toRole?: string
  /** For 'restored': FRONTEND_ORIGIN + '/login'. */
  loginUrl?: string
}
