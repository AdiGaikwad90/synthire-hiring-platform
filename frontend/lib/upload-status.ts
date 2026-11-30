import { plural } from './utils'

/**
 * Upload-row state for ResumeBatchModal, derived rather than stored: given
 * whether the upload was accepted, what the candidate record says and how many
 * progress checks have run, there is exactly one right row (SYN-005).
 *
 * Processing runs on a queue and can legitimately outlast the dialog's polling
 * window (retries, or waiting for the daily AI budget to reset), so running
 * out of checks is "background", not "error".
 */
export type UploadRowStatus = 'uploading' | 'queued' | 'parsing' | 'scoring' | 'done' | 'error' | 'background'

/** What a row says about its state when it has nothing more specific (a score, a reason) to show. */
export const UPLOAD_STATUS_LABELS: Record<UploadRowStatus, string> = {
  uploading: 'Uploading',
  queued: 'Waiting to be read',
  parsing: 'Reading the resume',
  scoring: 'Scoring against the job',
  done: 'Done',
  error: 'Failed',
  background: 'Taking longer than usual',
}

/** 60 checks × 2 s = 2 minutes of polling in the dialog. */
export const UPLOAD_POLL_TICKS = 60
export const UPLOAD_POLL_MS = 2000

export interface UploadRowInput {
  /** The server accepted the file and returned a candidate id. */
  accepted: boolean
  /** Why the upload request was refused, if it was. */
  uploadError: string | null
  /** The candidate as last fetched; null before the first check. */
  candidate: { processing_status?: string | null; processing_error?: string | null; overall_score?: number | null } | null
  /** Progress checks completed so far. */
  ticks: number
}

export interface UploadRow {
  status: UploadRowStatus
  score: number | null
  /** Shown under the file name: the score, or why it failed. */
  sub?: string
}

export function uploadRow({ accepted, uploadError, candidate, ticks }: UploadRowInput): UploadRow {
  if (uploadError) return { status: 'error', score: null, sub: uploadError }
  if (!accepted) return { status: 'uploading', score: null }

  const processing = candidate?.processing_status
  if (processing === 'complete') {
    const score = candidate?.overall_score ?? null
    return score == null ? { status: 'done', score: null } : { status: 'done', score, sub: `Score: ${score}%` }
  }
  if (processing === 'error') {
    return { status: 'error', score: null, sub: candidate?.processing_error?.trim() || 'Processing failed' }
  }
  if (ticks > UPLOAD_POLL_TICKS) return { status: 'background', score: null }
  if (processing === 'parsing' || processing === 'scoring') return { status: processing, score: null }
  return { status: 'queued', score: null }
}

/** How soon to check an uploaded candidate again; false once it is finished, failed, or the window has passed. */
export function uploadPollInterval(processingStatus: string | null | undefined, ticks: number): number | false {
  if (processingStatus === 'complete' || processingStatus === 'error' || ticks > UPLOAD_POLL_TICKS) return false
  return UPLOAD_POLL_MS
}

export function isSettledUploadStatus(s: UploadRowStatus): boolean {
  return s === 'done' || s === 'error' || s === 'background'
}

/**
 * What the upload dialog says once no file is waiting on it any more: whether
 * the batch is finished, one sentence about it, and whether there are
 * candidates to go and look at. It used to say "Complete" and "Done — 0 strong
 * matches" also when every file had failed or was still being processed
 * (SYN-032). A resume is a candidate from the moment its upload is accepted —
 * one still being processed too; a failed one is not.
 */
export function batchOutcome(rows: readonly Pick<UploadRow, 'status' | 'score'>[]): { finished: boolean; summary: string; canViewCandidates: boolean } {
  const processed = rows.filter((r) => r.status === 'done')
  const failed = rows.filter((r) => r.status === 'error').length
  const running = rows.length - processed.length - failed
  if (rows.length === 0) return { finished: true, summary: '', canViewCandidates: false }

  const failedNote = failed > 0 ? ` ${failed} could not be processed.` : ''
  if (running > 0) {
    // Already a candidate, shown as "Processing" in the job's list, which keeps itself up to date.
    const summary = running === 1
      ? "1 resume is still being processed. It is among the job's candidates and updates when it is done."
      : `${running} resumes are still being processed. They are among the job's candidates and update when they are done.`
    return { finished: false, summary: summary + failedNote, canViewCandidates: true }
  }
  if (processed.length === 0) {
    const summary = failed === 1
      ? 'The resume could not be processed. The reason is beside the file.'
      : `None of the ${failed} resumes could be processed. The reason is beside each file.`
    return { finished: true, summary, canViewCandidates: false }
  }
  const scores = processed.map((r) => r.score ?? 0)
  const strong = scores.filter((s) => s >= 80).length
  const medium = scores.filter((s) => s >= 60 && s < 80).length
  const summary = `Done — ${plural(strong, 'strong match', 'strong matches')} (≥80%), ${medium} medium (60–79%).${failedNote}`
  return { finished: true, summary, canViewCandidates: true }
}

