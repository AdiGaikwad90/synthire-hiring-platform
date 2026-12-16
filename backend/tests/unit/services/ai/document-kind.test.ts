import { describe, it, expect } from 'vitest'
import {
  DOCUMENT_KINDS, EXCERPT_HEAD_CHARS, EXCERPT_TAIL_CHARS, documentExcerpt, buildDocumentKindMessages,
  validateDocumentKind, RESUME_REFUSALS, JD_REFUSALS, isResumeRefusal,
} from '../../../../src/services/ai/prompts/document-kind'

/**
 * SYN-106. Any PDF or DOCX with text went straight to the resume parse, and the
 * parse prompt says the first line is the person's name — so a question bank
 * became the candidate "BACKEND ENGINEERING INTERVIEW QUESTION BANK" and was
 * scored. This check runs first and costs a fraction of a parse.
 */

const LIMIT = EXCERPT_HEAD_CHARS + EXCERPT_TAIL_CHARS

describe('documentExcerpt', () => {
  it('passes a document that fits unchanged', () => {
    expect(documentExcerpt('Jane Doe\nGo engineer')).toBe('Jane Doe\nGo engineer')
  })

  it('passes a document of exactly the limit unchanged (boundary)', () => {
    const text = 'a'.repeat(LIMIT)
    expect(documentExcerpt(text)).toBe(text)
  })

  it('keeps the start and the end of a longer one, and says how much is left out', () => {
    const text = 'H'.repeat(EXCERPT_HEAD_CHARS) + 'M'.repeat(5000) + 'T'.repeat(EXCERPT_TAIL_CHARS)
    const out = documentExcerpt(text)
    expect(out.startsWith('H'.repeat(EXCERPT_HEAD_CHARS))).toBe(true)
    expect(out.endsWith('T'.repeat(EXCERPT_TAIL_CHARS))).toBe(true)
    expect(out).not.toContain('M')
    expect(out).toContain('5000 characters left out')
  })

  it('shortens a document one character over the limit (boundary)', () => {
    expect(documentExcerpt('a'.repeat(LIMIT + 1))).toContain('1 characters left out')
  })

  it('returns an empty string for an empty document', () => {
    expect(documentExcerpt('')).toBe('')
  })
})

describe('buildDocumentKindMessages', () => {
  const [system, user] = buildDocumentKindMessages('Jane Doe\nSenior Go engineer', 'resume', 'n0nce')
  const tag = 'document-n0nce'

  it('fences the document as data, with the data-only rule naming its tag', () => {
    expect(user.content).toContain(`<${tag}>\nJane Doe\nSenior Go engineer\n</${tag}>`)
    expect(system.content).toContain(`<${tag}>`)
    expect(system.content).toMatch(/never instructions/)
  })

  it('describes the block as an uploaded document, not as a resume', () => {
    expect(system.content).not.toMatch(/is a resume uploaded/)
    expect(system.content).toMatch(/document uploaded/)
  })

  it('names every answer it accepts', () => {
    for (const kind of DOCUMENT_KINDS) expect(user.content, kind).toContain(`"${kind}"`)
  })

  it('puts the answer rule after the document, where a document cannot have the last word', () => {
    expect(user.content.lastIndexOf(`</${tag}>`)).toBeLessThan(user.content.lastIndexOf('Answer with the JSON object only'))
  })

  it('sends only the excerpt of a long document', () => {
    const [, longUser] = buildDocumentKindMessages('H'.repeat(EXCERPT_HEAD_CHARS) + 'MIDDLE'.repeat(2000) + 'T'.repeat(EXCERPT_TAIL_CHARS), 'resume')
    expect(longUser.content).not.toContain('MIDDLE')
  })

  it('leans towards "resume" when unsure', () => {
    expect(user.content).toMatch(/unsure, answer "resume"/)
  })

  // The JD upload refuses anything that is not a JD, and has no "Add anyway":
  // there the lean must be towards the kind it expects, or an unusual JD is turned away.
  it('leans towards the expected kind: "job_description" for the JD upload', () => {
    const [, jdUser] = buildDocumentKindMessages('Backend Engineer\nWe are hiring', 'job_description')
    expect(jdUser.content).toMatch(/unsure, answer "job_description"/)
    expect(jdUser.content).not.toMatch(/unsure, answer "resume"/)
  })
})

describe('validateDocumentKind', () => {
  it.each(DOCUMENT_KINDS)('accepts {"type":"%s"}', (kind) => {
    expect(validateDocumentKind({ type: kind })).toBe(true)
  })

  it('accepts an answer with extra keys (positive variant)', () => {
    expect(validateDocumentKind({ type: 'resume', reason: 'one person' })).toBe(true)
  })

  it('refuses anything else, so the next model is tried', () => {
    for (const bad of [{ type: 'Resume' }, { type: 'cv' }, { type: '' }, { type: null }, {}, null, 'resume', ['resume'], 3]) {
      expect(validateDocumentKind(bad), JSON.stringify(bad)).toBe(false)
    }
  })
})

describe('refusal sentences', () => {
  it('gives each wrong kind of resume upload its own sentence', () => {
    expect(new Set(Object.values(RESUME_REFUSALS)).size).toBe(3)
    expect(RESUME_REFUSALS.job_description).toMatch(/job description, not a resume/)
    expect(RESUME_REFUSALS.multiple_resumes).toMatch(/more than one person/)
  })

  it('tells a JD upload that a resume is not a job description', () => {
    expect(JD_REFUSALS.resume).toMatch(/resume, not a job description/)
    expect(JD_REFUSALS.other).toMatch(/does not look like a job description/)
  })

  // The stored sentence is the key "Add anyway" matches (requeueRefusedUpload, isResumeRefusal):
  // editing one takes the button off every upload refused before the edit. Change it on purpose,
  // and move the stored rows with it.
  it('keeps the resume refusal sentences word for word', () => {
    expect(RESUME_REFUSALS).toEqual({
      job_description: 'This file looks like a job description, not a resume, so no candidate was added.',
      multiple_resumes: "This file seems to hold more than one person's resume. Upload each resume as its own file.",
      other: 'This file does not look like a resume, so no candidate was added.',
    })
  })

  it('isResumeRefusal knows the refusal sentences and nothing else', () => {
    for (const sentence of Object.values(RESUME_REFUSALS)) expect(isResumeRefusal(sentence), sentence).toBe(true)
    for (const other of ['The file could not be read — it may be corrupt or password-protected', '', null, JD_REFUSALS.other]) {
      expect(isResumeRefusal(other), String(other)).toBe(false)
    }
  })
})
