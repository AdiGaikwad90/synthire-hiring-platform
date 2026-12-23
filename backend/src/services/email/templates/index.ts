import type {
  EmailType,
  TemplateData,
  MagicLinkTemplateData,
  ResumeUploadedTemplateData,
  InterviewScheduledTemplateData,
  FeedbackReminderTemplateData,
  InterviewReminderTemplateData,
  InterviewCancelledTemplateData,
  InterviewRescheduledTemplateData,
  TeamInviteTemplateData,
  PasswordResetTemplateData,
  EmailChangeTemplateData,
  EmailChangedTemplateData,
  TeamChangeTemplateData,
} from '../../../types/email'
import { renderMagicLink } from './magic-link'
import { renderResumeUploaded } from './resume-uploaded'
import { renderInterviewScheduled } from './interview-scheduled'
import { renderFeedbackReminder } from './feedback-reminder'
import { renderInterviewReminder } from './interview-reminder'
import { renderInterviewCancelled, renderInterviewRescheduled } from './interview-changed'
import { renderTeamInvite } from './team-invite'
import { renderPasswordReset } from './password-reset'
import { renderEmailChange, renderEmailChanged } from './email-change'
import { renderTeamChange } from './team-change'

export { renderMagicLink } from './magic-link'
export { renderResumeUploaded } from './resume-uploaded'
export { renderInterviewScheduled } from './interview-scheduled'
export { renderFeedbackReminder } from './feedback-reminder'
export { renderInterviewReminder } from './interview-reminder'
export { renderInterviewCancelled, renderInterviewRescheduled } from './interview-changed'
export { renderTeamInvite } from './team-invite'
export { renderPasswordReset } from './password-reset'
export { renderEmailChange, renderEmailChanged } from './email-change'
export { renderTeamChange } from './team-change'

export function renderTemplate(
  emailType: EmailType,
  templateData: TemplateData
): { subject: string; html: string } {
  switch (emailType) {
    case 'magic_link': return renderMagicLink(templateData as MagicLinkTemplateData)
    case 'resume_uploaded': return renderResumeUploaded(templateData as ResumeUploadedTemplateData)
    case 'interview_scheduled': return renderInterviewScheduled(templateData as InterviewScheduledTemplateData)
    case 'feedback_reminder': return renderFeedbackReminder(templateData as FeedbackReminderTemplateData)
    case 'interview_reminder': return renderInterviewReminder(templateData as InterviewReminderTemplateData)
    case 'interview_cancelled': return renderInterviewCancelled(templateData as InterviewCancelledTemplateData)
    case 'interview_rescheduled': return renderInterviewRescheduled(templateData as InterviewRescheduledTemplateData)
    case 'team_invite': return renderTeamInvite(templateData as TeamInviteTemplateData)
    case 'password_reset': return renderPasswordReset(templateData as PasswordResetTemplateData)
    case 'email_change': return renderEmailChange(templateData as EmailChangeTemplateData)
    case 'email_changed': return renderEmailChanged(templateData as EmailChangedTemplateData)
    case 'team_change': return renderTeamChange(templateData as TeamChangeTemplateData)
    default: {
      const _exhaustive: never = emailType
      throw new Error(`Unknown email type: ${_exhaustive}`)
    }
  }
}
