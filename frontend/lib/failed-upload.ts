import { FAILED_NAME, candidateDisplay } from './candidate-display'
import { resumeFile } from './resume-file'

/**
 * What the page of a failed upload says (SYN-128). A failed upload is not a
 * candidate (SYN-008): its page gives the reason, the file, and what the
 * recruiter can do with it — nothing of a score, a stage or a parsed resume.
 */
export interface FailedUploadPage {
  /** The name read from the file before it failed; null when none was read. */
  nameRead: string | null
  /** The name the file had when it was uploaded; null for a row from before it was stored (SYN-116). */
  fileName: string | null
  reason: string
  advice: string
  /** null when the file was never stored. `preview`: a browser can show it in a frame. */
  file: { preview: boolean; filename: string } | null
}

export const FAILED_ADVICE = {
  addAnyway: 'If this file is one person\'s resume, choose "Add anyway". If it is not, remove it.',
  retry: 'Remove it, then upload the resume again.',
} as const

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim()) || null

/**
 * What a failed upload is called in the failed-uploads list (SYN-116): the
 * name its file had, which tells two uploads apart; for a row from before that
 * name was stored, the name read from the file; else "Upload failed".
 */
export function failedUploadLabel(upload: { file_name?: string | null; name?: string | null }): string {
  return text(upload.file_name) ?? text(upload.name) ?? FAILED_NAME
}

/** `upload` is a row whose processing failed (`processing_status: 'error'`). */
export function failedUploadPage(upload: {
  name?: string | null
  file_name?: string | null
  processing_status?: string | null
  processing_error?: string | null
  resume_url?: string | null
  can_add_anyway?: boolean
}): FailedUploadPage {
  const name = candidateDisplay(upload).name
  // The API stores a file that starts with "PK" as .docx — a Word file or any
  // other ZIP, such as a spreadsheet — so the download name does not say "resume".
  const file = resumeFile(upload, '')
  return {
    nameRead: name === FAILED_NAME ? null : name,
    fileName: text(upload.file_name),
    reason: upload.processing_error?.trim() || 'Processing failed',
    advice: upload.can_add_anyway ? FAILED_ADVICE.addAnyway : FAILED_ADVICE.retry,
    file: file && { preview: file.viewable, filename: `failed-upload.${file.ext}` },
  }
}
