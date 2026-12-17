import { plural } from './utils'

/**
 * Upload-row state for ResumeBatchModal, derived rather than stored: given
 * whether the upload was accepted, what the candidate record says and how long
 * the batch has stood still, there is exactly one right row (SYN-005).
 *
 * Processing runs on a queue and can stand still for a long time (retries, or
 * waiting for the daily AI budget to reset), so a batch in which nothing has
 * moved for 2 minutes is "background", not "error". The dialog goes on
 * checking, less often, for 30 more minutes, and a row leaves "background"
 * when its file moves again (SYN-115).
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

/** 60 checks × 2 s: after 2 minutes in which no file of the batch changed state, the rest are "background". */
export const UPLOAD_POLL_TICKS = 60
export const UPLOAD_POLL_MS = 2000
/** How often a batch that stands still is checked. */
export const UPLOAD_SLOW_POLL_MS = 10_000
/**
 * 180 more checks × 10 s: after 30 more minutes in which nothing moved, the
 * dialog stops checking. A file can wait a day for the next day's AI budget,
 * and each check reads rows of the database. The files are among the job's
 * candidates, and that list keeps itself up to date.
 */
export const UPLOAD_STOP_TICKS = UPLOAD_POLL_TICKS + 180
/** The most files one check asks about: PROCESSING_IDS_MAX in backend/src/types/api.ts. */
export const UPLOAD_PROGRESS_IDS_MAX = 100
/** MAX_UPLOAD_BYTES in every environment of backend/wrangler.toml: 10 MB. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

export interface UploadRowInput {
  /** The server accepted the file and returned a candidate id. */
  accepted: boolean
  /** Why the upload request was refused, if it was. */
  uploadError: string | null
  /** The candidate as last fetched; null before the first check. */
  candidate: { processing_status?: string | null; processing_error?: string | null; overall_score?: number | null } | null
  /** Checks in a row in which no file of the batch changed state (`UploadProgress.quiet`). */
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
  // Only a file that was answered for can stand still: one not checked yet is
  // new. Once the checks have stopped, no file is followed any more.
  if (ticks > UPLOAD_STOP_TICKS || (candidate && ticks > UPLOAD_POLL_TICKS)) return { status: 'background', score: null }
  if (processing === 'parsing' || processing === 'scoring') return { status: processing, score: null }
  return { status: 'queued', score: null }
}

/** What one check answers for a file: `GET /api/candidates/processing`. */
export interface UploadProgressItem {
  id: string
  processing_status: string
  processing_error: string | null
  overall_score: number | null
}

/** What a dialog knows about the files it follows. */
export interface UploadProgress {
  /** The last answer for each file, by candidate id. */
  byId: Record<string, UploadProgressItem>
  /** Checks in a row in which no file changed state. */
  quiet: number
}

export const NO_UPLOAD_PROGRESS: UploadProgress = { byId: {}, quiet: 0 }

/** The files to ask about: not finished, not failed, and no more than one request takes — the rest wait their turn. */
export function pendingUploadIds(ids: readonly string[], byId: UploadProgress['byId']): string[] {
  return ids
    .filter((id) => byId[id]?.processing_status !== 'complete' && byId[id]?.processing_status !== 'error')
    .slice(0, UPLOAD_PROGRESS_IDS_MAX)
}

/**
 * What is known after a check that asked about `asked` and was answered
 * `items`. A file the answer leaves out is gone (deleted from another screen):
 * it settles as failed, or it would be asked about until the checks stop.
 */
export function mergeProgress(known: UploadProgress, asked: readonly string[], items: readonly UploadProgressItem[]): UploadProgress {
  const answered = new Map(items.map((c) => [c.id, c]))
  const byId = { ...known.byId }
  let moved = false
  for (const id of asked) {
    const now = answered.get(id) ?? { id, processing_status: 'error', processing_error: 'This upload was removed', overall_score: null }
    if (now.processing_status !== known.byId[id]?.processing_status) moved = true
    byId[id] = now
  }
  return { byId, quiet: moved ? 0 : known.quiet + 1 }
}

/**
 * How soon to check the batch again: every 2 seconds while it moves, less
 * often once nothing has moved for the window, and not at all (false) when no
 * file is in progress or nothing has moved for 30 more minutes. One request a
 * check, however many files (SYN-139).
 */
export function uploadPollInterval(pending: number, quiet: number): number | false {
  if (pending === 0 || quiet > UPLOAD_STOP_TICKS) return false
  return quiet > UPLOAD_POLL_TICKS ? UPLOAD_SLOW_POLL_MS : UPLOAD_POLL_MS
}

/**
 * One check of a batch: asks `ask` about the files of `ids` still in progress
 * and adds the answer to what is known. It does not throw. A check whose
 * request fails (a 503, a network error) is a check in which nothing moved,
 * so a batch that cannot be checked slows down and stops like one that stands
 * still. (While the browser reports itself offline React Query sends no
 * check: nothing is asked and nothing is counted.)
 *
 * `known` is read again when the answer comes: a restart made while the
 * request was out (an upload accepted) is kept.
 */
export async function checkUploads(
  known: () => UploadProgress,
  ids: readonly string[],
  ask: (ids: string[]) => Promise<{ items: UploadProgressItem[] }>,
): Promise<UploadProgress> {
  const asked = pendingUploadIds(ids, known().byId)
  try {
    const items = asked.length ? (await ask(asked)).items : []
    return mergeProgress(known(), asked, items)
  } catch {
    return mergeProgress(known(), [], [])
  }
}

/** How soon to check again, from what the last check knew; `undefined` before the first answer. */
export function nextUploadCheck(ids: readonly string[], progress: UploadProgress = NO_UPLOAD_PROGRESS): number | false {
  return uploadPollInterval(pendingUploadIds(ids, progress.byId).length, progress.quiet)
}

/**
 * An upload accepted now is a move: the quiet count starts again, so a batch
 * that slowed down or stopped is checked again — "Upload more" after a batch
 * that stands still, or a file whose upload took long.
 */
export function restartChecks(progress: UploadProgress | undefined): UploadProgress | undefined {
  return progress && { ...progress, quiet: 0 }
}

/** A file's size as a row shows it: "under 1 KB", "22 KB", "5.3 MB". */
export function fileSizeLabel(bytes: number): string {
  if (!(bytes >= 1024)) return 'under 1 KB'
  if (bytes < 1024 * 1024) return `${Math.floor(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Why a picked file cannot be uploaded, or null. The API's own checks, made in
 * the browser before the file is sent (SYN-115): not empty, not over the size
 * limit, and a PDF or a .docx by its first bytes — detectFileType() in
 * backend/src/services/parsing/detector.ts — not by its name. The API checks again.
 */
export async function pickedFileProblem(file: Pick<File, 'size' | 'slice'>): Promise<string | null> {
  if (file.size === 0) return 'The file is empty'
  if (file.size > MAX_UPLOAD_BYTES) return 'Larger than 10 MB'
  let head: Uint8Array
  try {
    head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  } catch {
    return 'The file could not be read'
  }
  const pdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 // %PDF
  const zip = head[0] === 0x50 && head[1] === 0x4b // PK: a .docx is a zip
  return pdf || zip ? null : 'Not a PDF or Word (.docx) file'
}

/** Same name, size and date is the same file: what tells the picked files apart. */
export const pickedFileKey = (f: Pick<File, 'name' | 'size' | 'lastModified'>): string => `${f.name}|${f.size}|${f.lastModified}`

/** The files of `incoming` that are not in `current` and not given twice. */
export function withoutRepeats<F extends Pick<File, 'name' | 'size' | 'lastModified'>>(current: readonly F[], incoming: readonly F[]): F[] {
  const seen = new Set(current.map(pickedFileKey))
  return incoming.filter((f) => !seen.has(pickedFileKey(f)) && seen.add(pickedFileKey(f)))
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

