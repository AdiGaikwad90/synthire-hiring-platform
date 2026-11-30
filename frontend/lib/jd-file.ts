/**
 * The job description file attached to a job, for the job page's "View" and
 * "Download" (SYN-033). The API serves a stored file that ends in `.docx` as a
 * Word document and anything else as a PDF (`GET /api/jobs/:id/jd`); this says
 * the same, and gives the file a name for the disk made from the job's title.
 */
export interface JdFile {
  ext: 'pdf' | 'docx'
  /** What to call the file's type on screen. */
  kind: 'PDF' | 'Word (.docx)'
  /** A browser shows a PDF; a Word file can only be downloaded. */
  viewable: boolean
  filename: string
}

const TITLE_MAX = 80

/** The title as part of a file name: no path parts, nothing a file system refuses, no leading or trailing dots. */
function fileNamePart(title: unknown): string {
  if (typeof title !== 'string') return ''
  return title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, TITLE_MAX)
    .trim()
}

export function jdFile(job: { title?: string | null; jd_url?: string | null } | null | undefined): JdFile | null {
  const stored = typeof job?.jd_url === 'string' ? job.jd_url.trim() : ''
  if (!stored) return null
  // The same test as the API's, to the letter: the page must not call a file Word that the API serves as a PDF.
  const ext = stored.endsWith('.docx') ? 'docx' : 'pdf'
  const title = fileNamePart(job?.title)
  return {
    ext,
    kind: ext === 'pdf' ? 'PDF' : 'Word (.docx)',
    viewable: ext === 'pdf',
    filename: `${title ? `${title} - job description` : 'Job description'}.${ext}`,
  }
}
