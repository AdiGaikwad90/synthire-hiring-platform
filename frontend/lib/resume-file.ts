import { apiFetchBlob } from './api'

/**
 * A candidate's original resume file, for the candidate page and the interview
 * room (SYN-061). The API serves a stored file that ends in `.docx` as a Word
 * document and anything else as a PDF (`GET /api/candidates/:id/resume`). A
 * browser shows a PDF in a frame by itself (`viewable`); a Word file is drawn
 * as its pages by `DocxPreview` (SYN-159).
 */
export interface ResumeFile {
  ext: 'pdf' | 'docx'
  viewable: boolean
  filename: string
}

/** For a Word file that `DocxPreview` could not draw. */
export const WORD_PREVIEW_NOTE = 'This Word file cannot be shown as pages. Showing the parsed resume instead.'

/**
 * The address of a PDF for a frame (SYN-147). Chrome's viewer opens with a panel
 * of page pictures and its own bar, which left about 125 px of a resume to see:
 * this asks for neither, and for a page as wide as the frame. A viewer that does
 * not know these words ignores them.
 */
export const pdfFrameUrl = (url: string): string => `${url}#toolbar=0&navpanes=0&view=FitH`

export function resumeFile(candidate: { resume_url?: string | null } | null | undefined, name: string): ResumeFile | null {
  const stored = candidate?.resume_url
  if (!stored) return null
  const ext = stored.endsWith('.docx') ? 'docx' : 'pdf'
  return { ext, viewable: ext === 'pdf', filename: `${name.replace(/\s+/g, '_')}_Resume.${ext}` }
}

/** Saves the original file. `apiFetchBlob`, not raw fetch: it renews an expired access token. */
export async function downloadResume(candidateId: string, filename: string): Promise<void> {
  const blob = await apiFetchBlob(`/api/candidates/${candidateId}/resume`)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  // In the page when it is pressed, and the address kept for a minute: some browsers
  // do not save from a link that is not in the page, or read the file after the press.
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
