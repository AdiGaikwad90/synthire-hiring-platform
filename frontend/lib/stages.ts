import type { Stage } from './types'

/**
 * The stages a candidate moves through — the one list the filter, the card
 * badge and the stage pill all read. Keep it in step with CANDIDATE_STAGES in
 * backend/src/types/api.ts: the API refuses any other value.
 *
 * The Candidates page used to keep its own list with "Applied" and
 * "Interviewing", which are not stages, so those filters matched nothing and
 * five real stages could not be picked (SYN-006).
 */
export const STAGES = ['new', 'shortlisted', 'scheduled', 'inprogress', 'feedback', 'hired', 'rejected'] as const satisfies readonly Stage[]

export const STAGE_LABELS: Record<Stage, string> = {
  new: 'New',
  shortlisted: 'Shortlisted',
  scheduled: 'Scheduled',
  inprogress: 'In Progress',
  feedback: 'Feedback',
  hired: 'Hired',
  rejected: 'Rejected',
}

const isStage = (value: unknown): value is Stage => STAGES.includes(value as Stage)

/** Options for a stage filter; "" means no filter. */
export const STAGE_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'All Stages' },
  ...STAGES.map((value) => ({ value, label: STAGE_LABELS[value] })),
]

/** A stage's display name; an unknown value is shown as-is, capitalised. */
export function stageLabel(stage: string | null | undefined): string {
  if (isStage(stage)) return STAGE_LABELS[stage]
  return stage ? stage.charAt(0).toUpperCase() + stage.slice(1) : ''
}

/** Badge colour for a stage: where the candidate stands at a glance. */
export function stageTone(stage: string | null | undefined): 'success' | 'danger' | 'primary' | 'neutral' {
  if (stage === 'shortlisted' || stage === 'hired') return 'success'
  if (stage === 'rejected') return 'danger'
  if (stage === 'scheduled' || stage === 'inprogress' || stage === 'feedback') return 'primary'
  return 'neutral'
}

/**
 * An audit-log row (SYN-056) as a phrase for the activity feed:
 * "<who> <action> <job>". `who` is the actor; a row from before the log
 * recorded actors names the candidate instead, as the feed did before. A
 * deleted candidate is not named. `type` picks the row's icon and tone.
 */
export function activityEvent(a: {
  action: string | null | undefined; actorName: string | null; candidateName: string | null; jobTitle: string | null; toStage: string | null | undefined
}): { who: string; action: string; type: 'screen' | 'interview' | 'move' | 'offer' | 'reject' | 'neutral' } {
  // No job to name after it (SYN-092): no dangling "in" / "for".
  const job = (word: string) => (a.jobTitle ? ` ${word}` : '')
  const moveType = a.toStage === 'hired' ? 'offer' : a.toStage === 'rejected' ? 'reject' : 'move'
  const label = isStage(a.toStage) ? STAGE_LABELS[a.toStage] : null
  if (!a.actorName && (a.action === 'candidate_added' || a.action === 'stage_changed')) {
    const who = a.candidateName ?? 'A deleted candidate'
    if (a.action === 'candidate_added') return { who, action: `is a new candidate${job('for')}`, type: 'screen' }
    return label ? { who, action: `moved to ${label}${job('in')}`, type: moveType } : { who, action: `was updated${job('in')}`, type: 'move' }
  }
  const who = a.actorName ?? 'Someone'
  const cand = a.candidateName ?? 'a deleted candidate'
  if (a.action === 'candidate_added') return { who, action: `added ${cand}${job('to')}`, type: 'screen' }
  if (a.action === 'stage_changed' && label) return { who, action: `moved ${cand} to ${label}${job('in')}`, type: moveType }
  if (a.action === 'interview_scheduled') return { who, action: `scheduled an interview with ${cand}${job('for')}`, type: 'interview' }
  if (a.action === 'feedback_submitted') return { who, action: `sent feedback on ${cand}${job('for')}`, type: 'interview' }
  if (a.action === 'candidate_deleted') return { who, action: `deleted a candidate${job('from')}`, type: 'neutral' }
  return { who, action: `updated ${cand}${job('in')}`, type: 'move' }
}
