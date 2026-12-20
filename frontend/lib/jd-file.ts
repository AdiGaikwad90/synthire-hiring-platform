/**
 * The job description file attached to a job, for the job page and the
 * interview room (SYN-033). The API serves a stored file that ends in `.docx`
 * as a Word document and anything else as a PDF (`GET /api/jobs/:id/jd`); this
 * says the same, and gives the file a name for the disk made from the job's
 * title. Both types are shown: a PDF in a frame with `pdfFrameUrl()`, a Word
 * file as its pages by `DocxPreview` (SYN-160). A Word file must never go into
 * the frame for a PDF: Chrome downloads it, and WebKit shows its bytes as text.
 */
export interface JdFile {
  ext: 'pdf' | 'docx'
  /** What to call the file's type on screen. */
  kind: 'PDF' | 'Word (.docx)'
  filename: string
}

/** For a Word job description that `DocxPreview` could not draw. The screen offers the file beside it. */
export const JD_WORD_NOTE = 'This Word file cannot be shown as pages. Download it to read it.'

const TITLE_MAX = 80

/**
 * The title as part of a file name: no path separators, nothing a file system
 * refuses, no control characters or characters that turn the text around on
 * screen, no dots or spaces at either end.
 */
function fileNamePart(title: unknown): string {
  if (typeof title !== 'string') return ''
  return title
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, TITLE_MAX)
    .trim()
}

export function jdFile(job: { title?: string | null; jd_url?: string | null } | null | undefined): JdFile | null {
  const stored = typeof job?.jd_url === 'string' ? job.jd_url : ''
  if (!stored) return null
  // The API's own test (`GET /api/jobs/:id/jd`): the page must not call a file Word that the API serves as a PDF.
  const ext = stored.endsWith('.docx') ? 'docx' : 'pdf'
  const title = fileNamePart(job?.title)
  return {
    ext,
    kind: ext === 'pdf' ? 'PDF' : 'Word (.docx)',
    filename: `${title ? `${title} - job description` : 'Job description'}.${ext}`,
  }
}
