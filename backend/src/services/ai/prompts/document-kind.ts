import type { WorkersAIRequest } from '../workers-ai'
import { fence, dataOnlyRule } from './untrusted'

/**
 * What an uploaded file is, asked before any parse (SYN-106). Without it a
 * question bank, a job description or three resumes in one PDF were parsed
 * and scored as one candidate: the parse prompt takes the first line as the
 * person's name, and the score never asks whether the file was a resume.
 */
export const DOCUMENT_KINDS = ['resume', 'multiple_resumes', 'job_description', 'other'] as const
export type DocumentKind = (typeof DOCUMENT_KINDS)[number]

/** The check reads the start and the end: the end is where a second person's resume shows. */
export const EXCERPT_HEAD_CHARS = 12000
export const EXCERPT_TAIL_CHARS = 4000

export function documentExcerpt(text: string): string {
  const left = text.length - EXCERPT_HEAD_CHARS - EXCERPT_TAIL_CHARS
  if (left <= 0) return text
  return `${text.slice(0, EXCERPT_HEAD_CHARS)}\n[… ${left} characters left out …]\n${text.slice(-EXCERPT_TAIL_CHARS)}`
}

/**
 * `expected` is what the upload asked for: when unsure the model answers that,
 * because turning away the right file costs more than letting another through.
 * `nonce` is for tests; in use the block's tag is random on every call.
 */
export function buildDocumentKindMessages(text: string, expected: 'resume' | 'job_description', nonce?: string): WorkersAIRequest['messages'] {
  const what = expected === 'resume' ? 'resume' : 'job description'
  const doc = fence('document', documentExcerpt(text), nonce)
  return [
    {
      role: 'system',
      content: 'You sort the documents people upload to a hiring system. Return ONLY valid JSON. ' +
        dataOnlyRule(doc.tag, 'a document uploaded to a hiring system'),
    },
    {
      role: 'user',
      content: `Classify this document. Answer with one JSON object: {"type": "..."}, where type is one of:

- "resume": the resume or CV of ONE person, in any language or layout. This includes a LinkedIn or other profile export, an academic CV with publications, a very short resume, a student's resume with no work experience, and a resume that comes with a cover letter or a list of references.
- "multiple_resumes": the resumes or CVs of TWO OR MORE different people in one file, each with their own name and career history. Referees, managers, colleagues or co-authors named inside one person's resume do not make it two resumes.
- "job_description": a job posting, job advert or role description written by an employer: the role, its duties, and what it asks of applicants.
- "other": anything else, for example interview questions, a question bank, an interview guide or scorecard, a cover letter on its own, a certificate, an invoice, an article, slides, a report or a form.

When you are unsure, answer "${expected}": turning away a real ${what} costs more than letting another document through.
A long document is shortened: its start and its end are shown.

Document:
${doc.block}

Answer with the JSON object only.`,
    },
  ]
}

export function validateDocumentKind(data: unknown): data is { type: DocumentKind } {
  return (DOCUMENT_KINDS as readonly unknown[]).includes((data as { type?: unknown } | null)?.type)
}

/**
 * Fixed text, never the model's: what a resume upload says when the file is something else.
 * The stored sentence is also the key "Add anyway" matches: editing one takes the button off
 * every upload refused before the edit, unless the stored rows are moved with it.
 */
export const RESUME_REFUSALS: Record<Exclude<DocumentKind, 'resume'>, string> = {
  job_description: 'This file looks like a job description, not a resume, so no candidate was added.',
  multiple_resumes: "This file seems to hold more than one person's resume. Upload each resume as its own file.",
  other: 'This file does not look like a resume, so no candidate was added.',
}

/** True for a failed upload the check refused — the ones "Add anyway" can send on. */
export const isResumeRefusal = (reason: string | null | undefined): boolean =>
  (Object.values(RESUME_REFUSALS) as (string | null | undefined)[]).includes(reason)

const NOT_A_JD_RESUME = 'This file looks like a resume, not a job description. Upload the job description, or fill in the form yourself.'

/** What the JD upload says when the file is not a job description. */
export const JD_REFUSALS: Record<Exclude<DocumentKind, 'job_description'>, string> = {
  resume: NOT_A_JD_RESUME,
  multiple_resumes: NOT_A_JD_RESUME,
  other: 'This file does not look like a job description. Upload the job description, or fill in the form yourself.',
}
