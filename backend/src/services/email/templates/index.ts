import type {
  EmailType,
  TemplateData,
  MagicLinkTemplateData,
  ResumeUploadedTemplateData,
  InterviewScheduledTemplateData,
  FeedbackReminderTemplateData,
  InterviewReminderTemplateData,
  TeamInviteTemplateData,
  PasswordResetTemplateData,
  EmailChangeTemplateData,
  EmailChangedTemplateData,
} from '../../../types/email'
import { renderMagicLink } from './magic-link'
import { renderResumeUploaded } from './resume-uploaded'
import { renderInterviewScheduled } from './interview-scheduled'
import { renderFeedbackReminder } from './feedback-reminder'
import { renderInterviewReminder } from './interview-reminder'
import { renderTeamInvite } from './team-invite'
import { renderPasswordReset } from './password-reset'
import { renderEmailChange, renderEmailChanged } from './email-change'

export { renderMagicLink } from './magic-link'
export { renderResumeUploaded } from './resume-uploaded'
export { renderInterviewScheduled } from './interview-scheduled'
export { renderFeedbackReminder } from './feedback-reminder'
export { renderInterviewReminder } from './interview-reminder'
export { renderTeamInvite } from './team-invite'
export { renderPasswordReset } from './password-reset'
export { renderEmailChange, renderEmailChanged } from './email-change'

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
    case 'team_invite': return renderTeamInvite(templateData as TeamInviteTemplateData)
    case 'password_reset': return renderPasswordReset(templateData as PasswordResetTemplateData)
    case 'email_change': return renderEmailChange(templateData as EmailChangeTemplateData)
    case 'email_changed': return renderEmailChanged(templateData as EmailChangedTemplateData)
    default: {
      const _exhaustive: never = emailType
      throw new Error(`Unknown email type: ${_exhaustive}`)
    }
  }
}
