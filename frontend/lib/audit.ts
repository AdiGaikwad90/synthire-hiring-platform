import { candidateDisplay } from './candidate-display'
import { roleLabel } from './roles'
import { stageLabel } from './stages'
import { humanize } from './utils'

/**
 * One row of `GET /api/audit-log` (SYN-172). The API joins the names at read
 * time from rows of the same company: a name is null when the person or the
 * record is gone. `targetName` is a member's name, for a `user` target only.
 * `detail` is the row's facts (old and new role, an address, a title), or null.
 */
export interface AuditItem {
  id: string; action: string; actorId: string | null; actorName: string | null
  targetType: string | null; targetId: string | null; targetName: string | null
  candidateId: string | null; candidateName: string | null; jobId: string | null; jobTitle: string | null
  fromStage: string | null; toStage: string | null; detail: Record<string, unknown> | null; createdAt: string
}

/** A value of `detail` that can be printed: a non-empty string, else null. */
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)

/** A field name of a `job_changed` row, in words. */
const fieldLabel = (field: string): string => (field === 'jd' ? 'job description file' : humanize(field).toLowerCase())

/**
 * An audit row as one sentence: "Sam Lee changed Ana Ruiz from Interviewer to
 * Recruiter". No actor is "Someone"; a candidate that is gone is "a deleted
 * candidate", a member "a member". An action this release does not know (a
 * later one wrote it) is "did something else (<action>)". Never throws.
 */
export function auditSentence(item: AuditItem): string {
  const who = text(item.actorName) ?? 'Someone'
  const d = item.detail ?? {}
  const candidate = text(item.candidateName) ? candidateDisplay({ name: item.candidateName }).name : 'a deleted candidate'
  const member = text(item.targetName) ?? 'a member'
  const job = text(item.jobTitle)
  const inJob = (word: string) => (job ? ` ${word} ${job}` : '')
  const theJob = job ? `the job ${job}` : 'a job since deleted'
  const email = text(d.email)
  const role = text(d.role) ? ` as ${roleLabel(text(d.role))}` : ''
  const invitation = email ? `the invitation for ${email}` : 'an invitation'

  switch (item.action) {
    case 'candidate_added': return `${who} added ${candidate}${inJob('to')}`
    case 'stage_changed': {
      const from = text(item.fromStage) ? ` from ${stageLabel(item.fromStage)}` : ''
      const to = text(item.toStage) ? ` to ${stageLabel(item.toStage)}` : ''
      return `${who} moved ${candidate}${from}${to}${inJob('in')}`
    }
    case 'interview_scheduled': return `${who} scheduled an interview with ${candidate}${inJob('for')}`
    case 'feedback_submitted': return `${who} sent feedback on ${candidate}${inJob('for')}`
    case 'candidate_deleted': return `${who} deleted a candidate${inJob('from')}`
    case 'job_created': return `${who} created ${theJob}`
    case 'job_changed': {
      const fields = text(d.fields)?.split(',').filter(Boolean).map(fieldLabel).join(', ')
      return `${who} changed ${theJob}${fields ? `: ${fields}` : ''}`
    }
    case 'job_deleted': return text(d.title) ? `${who} deleted the job ${text(d.title)}` : `${who} deleted a job`
    case 'interview_cancelled': return `${who} cancelled the interview with ${candidate}${inJob('for')}`
    case 'interview_moved': return `${who} moved the interview with ${candidate}${inJob('for')} to a new time`
    case 'interviewer_assigned': return `${who} assigned an interviewer to the interview with ${candidate}${inJob('for')}`
    case 'invitation_sent': return `${who} invited ${email ?? 'someone'}${role}`
    case 'invitation_accepted': return `${who} accepted ${invitation}${role}`
    case 'invitation_withdrawn': return `${who} withdrew ${invitation}`
    case 'role_changed': {
      const from = text(d.from)
      const to = text(d.to)
      if (from && to) return `${who} changed ${member} from ${roleLabel(from)} to ${roleLabel(to)}`
      return `${who} changed the role of ${member}${to ? ` to ${roleLabel(to)}` : ''}`
    }
    case 'member_removed': return `${who} removed ${member} from the team`
    case 'member_restored': return `${who} brought ${member} back to the team`
    case 'password_changed': return `${who} changed their password`
    case 'signed_out_everywhere': return `${who} signed out on every device`
    default: return `${who} did something else (${item.action})`
  }
}
