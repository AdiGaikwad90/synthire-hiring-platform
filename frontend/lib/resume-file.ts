import { apiFetchBlob } from './api'

/**
 * A candidate's original resume file, for the candidate page and the interview
 * room (SYN-061). The API serves a stored file that ends in `.docx` as a Word
 * document and anything else as a PDF (`GET /api/candidates/:id/resume`). A
 * browser shows a PDF in a frame; a Word file can only be downloaded.
 */
export interface ResumeFile {
  ext: 'pdf' | 'docx'
  viewable: boolean
  filename: string
}

export const WORD_PREVIEW_NOTE = "Preview isn't available for Word files. Showing the parsed resume instead."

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
  a.click()
  URL.revokeObjectURL(url)
}
