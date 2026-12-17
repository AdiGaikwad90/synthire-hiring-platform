import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { createFeedback } from '../../../src/db/queries/interviews'
import { FEEDBACK_TEXT_MAX } from '../../../src/types/api'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader, insertCandidate, insertInterview } from '../../setup/factories'

/**
 * SYN-119 — one limit for the three texts of interview feedback.
 *
 * The form showed "700/500" and sent all 700 characters, and the API stored
 * them: `submitFeedbackSchema` had no maximum on `strengths`, `weaknesses` or
 * `notes`. The limit is now FEEDBACK_TEXT_MAX (2,000) for each field, in the
 * API and in the form, and it counts what the form counts: the `length` of the
 * text, in UTF-16 units (an emoji is two).
 *
 * Case matrix: happy, variants, boundaries, invalid input and empty are below.
 * 401, 403 (an interviewer, another one's interview) and the other company's
 * 404 of this route are in interview-stage.test.ts, and its role rule is in
 * role-scoping.test.ts; this change does not touch them.
 */

const GOOD = { technical_score: 4, communication_score: 4, problem_solving_score: 3, culture_score: 5, recommendation: 'yes' }
const FIELDS = ['strengths', 'weaknesses', 'notes'] as const

let companyId: string
let recruiterId: string
let candidateId: string
let interviewId: string
let token: string
let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  ;({ companyId, recruiterId } = s)
  const jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId, 'Marcus Lee')
  await env.DB.prepare("UPDATE candidates SET status = 'scheduled' WHERE id = ?").bind(candidateId).run()
  interviewId = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
  // A test must never send real email, whatever a route does after its answer.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})

afterEach(() => fetchSpy.mockRestore())

async function call(method: string, path: string, body?: unknown) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...authHeader(token), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

const submit = (texts: Record<string, unknown>) => call('POST', `/api/interviews/${interviewId}/feedback`, { ...GOOD, ...texts })
const stored = () => env.DB.prepare('SELECT strengths, weaknesses, notes FROM interview_feedback WHERE interview_id = ?')
  .bind(interviewId).first<{ strengths: string | null; weaknesses: string | null; notes: string | null }>()
/** What a refused request must leave as it was. */
const untouched = async () => ({
  feedback: await stored(),
  interview: (await env.DB.prepare('SELECT status FROM interviews WHERE id = ?').bind(interviewId).first<{ status: string }>())!.status,
  candidate: (await env.DB.prepare('SELECT status FROM candidates WHERE id = ?').bind(candidateId).first<{ status: string }>())!.status,
  audit: (await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE company_id = ?').bind(companyId).first<{ n: number }>())!.n,
})

type Refusal = { success: boolean; error: string; details?: { fieldErrors: Record<string, string[]> } }

describe('POST /api/interviews/:id/feedback — the text limit, happy path', () => {
  it('stores each text whole at exactly the limit', async () => {
    const text = (c: string) => c.repeat(FEEDBACK_TEXT_MAX)

    const res = await submit({ strengths: text('s'), weaknesses: text('w'), notes: text('n') })

    expect(res.status).toBe(201)
    expect(await stored()).toEqual({ strengths: text('s'), weaknesses: text('w'), notes: text('n') })
  })

  it('has the limit the draft named: 2,000 characters for each field', () => {
    expect(FEEDBACK_TEXT_MAX).toBe(2000)
  })
})

describe('POST /api/interviews/:id/feedback — the text limit, positive variants', () => {
  it('takes feedback with no text at all', async () => {
    expect((await submit({})).status).toBe(201)
    expect(await stored()).toEqual({ strengths: null, weaknesses: null, notes: null })
  })

  // The form counts `value.length`. The API must count the same thing, or a
  // text the form allows is refused: 1,000 emoji are 2,000 units in both.
  it('counts as the form counts: 1,000 emoji are at the limit', async () => {
    const emoji = '😀'.repeat(FEEDBACK_TEXT_MAX / 2)
    expect(emoji.length).toBe(FEEDBACK_TEXT_MAX)

    expect((await submit({ notes: emoji })).status).toBe(201)
    expect((await stored())!.notes).toBe(emoji)
  })

  // The API counts and stores the text it was sent: "é" written as a letter
  // and a mark stays two code units. Made into one, the stored text would be
  // another text than the one the form counted.
  it.each(FIELDS)('counts a letter with a combining mark in %s as two, and stores it as it was sent', async (field) => {
    const marked = 'e\u0301'.repeat(FEEDBACK_TEXT_MAX / 2)
    expect((await submit({ [field]: `${marked}x` })).status).toBe(422)
    expect(await stored()).toBeNull()

    expect((await submit({ [field]: marked })).status).toBe(201)
    expect((await stored())![field as 'notes']).toBe(marked)
  })

  // Spaces count in the form, so they are stored: at the end of a line, at the
  // start and at the end of the text, and a tab.
  it.each(FIELDS)('stores the spaces and line breaks of %s as they were sent', async (field) => {
    const spaced = '  first line  \t\nsecond line   \n\n'
    expect((await submit({ [field]: spaced })).status).toBe(201)
    expect((await stored())![field as 'notes']).toBe(spaced)
  })
})

describe('POST /api/interviews/:id/feedback — the text limit, boundaries', () => {
  it.each(FIELDS)('refuses %s one character over the limit, names the field, and writes nothing', async (field) => {
    const before = await untouched()

    const res = await submit({ [field]: 'x'.repeat(FEEDBACK_TEXT_MAX + 1) })

    expect(res.status).toBe(422)
    const body = await res.json() as Refusal
    expect(body).toMatchObject({ success: false, error: 'Validation failed' })
    expect(Object.keys(body.details!.fieldErrors)).toEqual([field])
    expect(await untouched()).toEqual(before)
    expect(before.feedback).toBeNull()
  })

  // The form counts the spaces and the line breaks at the ends. A limit that
  // counted the text without them would take what the form refuses, and store
  // another text than the one that was sent.
  it.each(FIELDS)('counts the spaces at the ends of %s, and stores them', async (field) => {
    const padded = `  ${'x'.repeat(FEEDBACK_TEXT_MAX - 3)}\n`
    expect(padded.length).toBe(FEEDBACK_TEXT_MAX)

    const over = await submit({ [field]: `${padded} ` })
    expect(over.status).toBe(422)
    expect(await stored()).toBeNull()

    expect((await submit({ [field]: padded })).status).toBe(201)
    expect((await stored())![field as 'notes']).toBe(padded)
  })

  it('refuses 1,000 emoji and one more character', async () => {
    const res = await submit({ strengths: '😀'.repeat(FEEDBACK_TEXT_MAX / 2) + 'x' })
    expect(res.status).toBe(422)
    expect(await stored()).toBeNull()
  })

  it('names every field that is over the limit', async () => {
    const long = 'x'.repeat(FEEDBACK_TEXT_MAX + 1)
    const body = await (await submit({ strengths: long, weaknesses: 'short', notes: long })).json() as Refusal
    expect(Object.keys(body.details!.fieldErrors).sort()).toEqual(['notes', 'strengths'])
  })
})

describe('POST /api/interviews/:id/feedback — the text limit, invalid and empty input', () => {
  it('refuses a text that is not text', async () => {
    const res = await submit({ notes: 12345 })
    expect(res.status).toBe(422)
    expect((await res.json() as Refusal).details!.fieldErrors.notes).toBeDefined()
    expect(await stored()).toBeNull()
  })

  it('takes an empty text', async () => {
    expect((await submit({ strengths: '', weaknesses: '', notes: '' })).status).toBe(201)
  })
})

describe('GET /api/interviews/:id/feedback — feedback stored before the limit', () => {
  // Older feedback stays as stored: nothing is cut, and it is read whole.
  it('answers a text longer than the limit whole', async () => {
    const old = 'An older note. '.repeat(200) // 3,000 characters
    expect(old.length).toBeGreaterThan(FEEDBACK_TEXT_MAX)
    await createFeedback(env.DB, { interview_id: interviewId, interviewer_id: recruiterId, ...GOOD, notes: old })

    const res = await call('GET', `/api/interviews/${interviewId}/feedback`)

    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { notes: string } }).data.notes).toBe(old)
  })
})
