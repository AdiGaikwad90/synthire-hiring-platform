import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader, insertCandidate, insertInterview, seedUser } from '../../setup/factories'

/**
 * SYN-034 — an interview moves the candidate through the pipeline.
 *
 * Before: scheduling an interview and sending its feedback left the candidate
 * in the stage a recruiter had last put them in, so a candidate with a
 * completed interview still read "Shortlisted" until someone moved the card.
 *
 * Now: scheduling moves a candidate to `scheduled`, feedback moves them to
 * `feedback` — forward only. A candidate already at or past that stage, and
 * one who is hired or rejected, is left exactly as they are: the stage a
 * recruiter set by hand is never undone by an interview.
 */

// Old enough that any write to the candidate shows.
const BEFORE = '2026-01-01T00:00:00.000Z'
const FUTURE = '2030-06-12T21:00:00.000Z'
const GOOD_FEEDBACK = { technical_score: 4, communication_score: 4, problem_solving_score: 3, culture_score: 5, recommendation: 'yes' }

let companyId: string
let recruiterId: string
let jobId: string
let candidateId: string
let token: string
let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId, 'Marcus Lee')
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
  // Scheduling drains the email queue in waitUntil — a test must never send real email.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})

afterEach(() => fetchSpy.mockRestore())

async function call(method: string, path: string, body: unknown, bearer: string | null = token, withEnv: Env = env as unknown as Env) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...(bearer ? authHeader(bearer) : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    withEnv,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

const schedule = (body: Record<string, unknown> = {}, id = candidateId) =>
  call('POST', '/api/interviews', { candidate_id: id, job_id: jobId, interviewer_id: recruiterId, scheduled_at: FUTURE, ...body })

const setStage = (status: string, id = candidateId) =>
  env.DB.prepare('UPDATE candidates SET status = ?, updated_at = ? WHERE id = ?').bind(status, BEFORE, id).run()

const candidate = async (id = candidateId) =>
  (await env.DB.prepare('SELECT status, updated_at FROM candidates WHERE id = ?').bind(id).first<{ status: string; updated_at: string }>())!

/** An interview that exists already, for the feedback route. */
const anInterview = (interviewerId = recruiterId) =>
  insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId })

describe('POST /api/interviews — moves the candidate to "scheduled"', () => {
  it('a new candidate is "scheduled" once an interview is scheduled', async () => {
    await setStage('new')

    expect((await schedule()).status).toBe(201)

    const after = await candidate()
    expect(after.status).toBe('scheduled')
    // `updated_at` is read as "when the candidate last moved" (SYN-013): a move re-dates it.
    expect(after.updated_at).not.toBe(BEFORE)
  })

  it('a shortlisted candidate is "scheduled" too', async () => {
    await setStage('shortlisted')
    expect((await schedule()).status).toBe(201)
    expect((await candidate()).status).toBe('scheduled')
  })

  it('a candidate at or past "scheduled", or hired or rejected, is not moved and not re-dated', async () => {
    for (const stage of ['scheduled', 'inprogress', 'feedback', 'hired', 'rejected']) {
      await setStage(stage)
      expect((await schedule()).status, stage).toBe(201)
      expect(await candidate(), `"${stage}" must stay as it is`).toEqual({ status: stage, updated_at: BEFORE })
    }
  })

  it('a second interview leaves the stage where the first one put it', async () => {
    await setStage('new')
    await schedule()
    const first = await candidate()

    expect((await schedule({ scheduled_at: '2030-06-13T21:00:00.000Z' })).status).toBe(201)

    expect(await candidate()).toEqual(first)
  })

  it('an interview that is refused moves nobody', async () => {
    await setStage('shortlisted')

    const res = await schedule({ scheduled_at: '2020-01-01T10:00:00.000Z' })

    expect(res.status).toBe(422)
    expect(await candidate()).toEqual({ status: 'shortlisted', updated_at: BEFORE })
  })

  it("another company's recruiter cannot move the candidate by scheduling", async () => {
    await setStage('new')
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })

    const res = await call('POST', '/api/interviews',
      { candidate_id: candidateId, job_id: jobId, interviewer_id: other.recruiterId, scheduled_at: FUTURE }, otherToken)

    expect(res.status).toBe(404)
    expect(await candidate()).toEqual({ status: 'new', updated_at: BEFORE })
  })

  it('only the candidate of the interview moves', async () => {
    const bystander = await insertCandidate(env.DB, companyId, jobId, 'Someone Else')
    await setStage('new')
    await setStage('new', bystander)

    await schedule()

    expect(await candidate(bystander)).toEqual({ status: 'new', updated_at: BEFORE })
  })
})

describe('POST /api/interviews/:id/feedback — moves the candidate to "feedback"', () => {
  it('a scheduled candidate is in "feedback" once the feedback is sent', async () => {
    const interviewId = await anInterview()
    await setStage('scheduled')

    expect((await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK)).status).toBe(201)

    const after = await candidate()
    expect(after.status).toBe('feedback')
    expect(after.updated_at).not.toBe(BEFORE)
  })

  it('every stage before "feedback" moves to it', async () => {
    for (const stage of ['new', 'shortlisted', 'inprogress']) {
      const interviewId = await anInterview()
      await setStage(stage)
      expect((await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK)).status, stage).toBe(201)
      expect((await candidate()).status, `from "${stage}"`).toBe('feedback')
    }
  })

  it('the interviewer the interview belongs to moves the candidate with their feedback', async () => {
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const interviewerToken = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    const interviewId = await anInterview(interviewerId)
    await setStage('scheduled')

    expect((await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK, interviewerToken)).status).toBe(201)

    expect((await candidate()).status).toBe('feedback')
  })

  it('a candidate in "feedback", hired or rejected is not moved and not re-dated', async () => {
    for (const stage of ['feedback', 'hired', 'rejected']) {
      const interviewId = await anInterview()
      await setStage(stage)
      expect((await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK)).status, stage).toBe(201)
      expect(await candidate(), `"${stage}" must stay as it is`).toEqual({ status: stage, updated_at: BEFORE })
    }
  })

  it('feedback that is refused moves nobody', async () => {
    const interviewId = await anInterview()
    await setStage('scheduled')

    const res = await call('POST', `/api/interviews/${interviewId}/feedback`, { ...GOOD_FEEDBACK, technical_score: 9 })

    expect(res.status).toBe(422)
    expect(await candidate()).toEqual({ status: 'scheduled', updated_at: BEFORE })
  })

  it("an interviewer cannot move a candidate through someone else's interview", async () => {
    const outsider = await seedUser(env.DB, companyId, 'interviewer')
    const outsiderToken = await signTestToken(env.JWT_SECRET, { sub: outsider, company_id: companyId, role: 'interviewer' })
    const interviewId = await anInterview()
    await setStage('scheduled')

    const res = await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK, outsiderToken)

    expect(res.status).toBe(403)
    expect(await candidate()).toEqual({ status: 'scheduled', updated_at: BEFORE })
  })

  it('no token, or the token of another company, moves nobody', async () => {
    const interviewId = await anInterview()
    await setStage('scheduled')
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })

    expect((await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK, null)).status).toBe(401)
    expect((await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK, otherToken)).status).toBe(404)

    expect(await candidate()).toEqual({ status: 'scheduled', updated_at: BEFORE })
  })
})

describe('the stage move fails — the interview and the feedback are still saved', () => {
  // The real database, except that the one statement that moves the stage throws.
  // A 500 here would invite a second interview (with its emails), or a second
  // feedback, which the API refuses — for something that was in fact saved.
  const stageMoveFails = (): Env => ({
    ...(env as unknown as Env),
    DB: new Proxy(env.DB, {
      get(db, key) {
        if (key !== 'prepare') return Reflect.get(db, key, db) as unknown
        return (sql: string) => {
          if (/UPDATE candidates SET status/.test(sql)) throw new Error('D1 is unavailable')
          return db.prepare(sql)
        }
      },
    }),
  })

  it('scheduling still answers 201, with the interview saved and the candidate where they were', async () => {
    await setStage('new')
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = await call('POST', '/api/interviews',
      { candidate_id: candidateId, job_id: jobId, interviewer_id: recruiterId, scheduled_at: FUTURE }, token, stageMoveFails())

    expect(res.status).toBe(201)
    const saved = await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE candidate_id = ?').bind(candidateId).first<{ n: number }>()
    expect(saved!.n).toBe(1)
    expect(await candidate()).toEqual({ status: 'new', updated_at: BEFORE })
  })

  it('feedback still answers 201, with the feedback saved', async () => {
    const interviewId = await anInterview()
    await setStage('scheduled')
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK, token, stageMoveFails())

    expect(res.status).toBe(201)
    const saved = await env.DB.prepare('SELECT COUNT(*) AS n FROM interview_feedback WHERE interview_id = ?').bind(interviewId).first<{ n: number }>()
    expect(saved!.n).toBe(1)
    expect(await candidate()).toEqual({ status: 'scheduled', updated_at: BEFORE })
  })
})
