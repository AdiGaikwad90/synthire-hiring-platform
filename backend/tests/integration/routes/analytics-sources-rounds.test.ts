import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import type { Env } from '../../../src/types/bindings'
import { CANDIDATE_SOURCES } from '../../../src/types/api'
import {
  seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader, insertCandidate, insertInterview, insertInterviewType, seedUser,
} from '../../setup/factories'

/**
 * SYN-041 — the two analytics charts that were never wired.
 *
 * Sources: nothing recorded where a candidate came from, and
 * `GET /api/analytics/sources` returned four hard-coded zero rows. The upload
 * now takes an optional `source` (migration 0020 adds `candidates.source`), and
 * the route counts the company's candidates per source, with hires and the
 * average score.
 *
 * Round pass rate: nothing aggregated feedback per interview round. The new
 * `GET /api/analytics/rounds` counts, per round, the feedback sent and how much
 * of it recommends hiring (`yes` or `strong_yes`).
 *
 * Case matrix per route below: happy, variants (no source / no round),
 * boundary (a round with no feedback is not listed; failed uploads not
 * counted), invalid (an unknown source on upload → 400, nothing stored), empty
 * ([] for a new company), tenant (another company's rows are not counted).
 * Auth (401, for /rounds) is in auth-matrix.test.ts, the interviewer's 403
 * in role-scoping.test.ts.
 */

const BLANK_PDF = Uint8Array.from(atob('JVBERi0xLjQKJSVFT0YK'), (ch) => ch.charCodeAt(0))
const FEEDBACK = { technical_score: 4, communication_score: 4, problem_solving_score: 3, culture_score: 5 }

let companyId: string
let recruiterId: string
let jobId: string
let token: string
let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
  // Feedback may queue emails drained in waitUntil — a test must never send real email.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})
afterEach(() => fetchSpy.mockRestore())

async function call(method: string, path: string, body?: BodyInit | object, bearer = token) {
  const ctx = createExecutionContext()
  const isForm = body instanceof FormData
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...authHeader(bearer), ...(body === undefined || isForm ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    }),
    { ...env, RESUME_QUEUE: { send: async () => {} } } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}
const data = async <T>(path: string, bearer = token) => {
  const res = await call('GET', path, undefined, bearer)
  expect(res.status, path).toBe(200)
  return ((await res.json()) as { data: T }).data
}

// The same file twice on a job is refused (SYN-117): each upload is another file.
let uploads = 0

function upload(source?: string) {
  const form = new FormData()
  form.append('jobId', jobId)
  if (source !== undefined) form.append('source', source)
  form.append('file', new File([BLANK_PDF, `%${uploads++}\n`], 'r.pdf', { type: 'application/pdf' }))
  return call('POST', '/api/candidates/upload', form)
}
const sourceOf = (id: string) => env.DB.prepare('SELECT source FROM candidates WHERE id = ?').bind(id).first<{ source: string | null }>().then((r) => r?.source)
const candidateCount = () => env.DB.prepare('SELECT COUNT(*) AS n FROM candidates WHERE company_id = ?').bind(companyId).first<{ n: number }>().then((r) => r!.n)

/** A processed candidate with a source, a stage and a score. */
async function candidate(source: string | null, status = 'new', score: number | null = null, processing = 'complete') {
  const id = await insertCandidate(env.DB, companyId, jobId)
  await env.DB.prepare('UPDATE candidates SET source = ?, status = ?, overall_score = ?, processing_status = ? WHERE id = ?')
    .bind(source, status, score, processing, id).run()
  return id
}

describe('POST /api/candidates/upload — the source', () => {
  it('happy path: the chosen source is stored on the new candidate', async () => {
    const res = await upload('referral')
    expect(res.status).toBe(202)
    expect(await sourceOf(((await res.json()) as { data: { candidateId: string } }).data.candidateId)).toBe('referral')
  })

  it('variant: no source, or an empty one, stores none', async () => {
    for (const s of [undefined, '']) {
      const res = await upload(s)
      expect(res.status, String(s)).toBe(202)
      expect(await sourceOf(((await res.json()) as { data: { candidateId: string } }).data.candidateId), String(s)).toBeNull()
    }
  })

  it('every source the API accepts is one the database accepts (the CHECK of migration 0020)', async () => {
    for (const s of CANDIDATE_SOURCES) {
      const res = await upload(s)
      expect(res.status, s).toBe(202)
    }
    expect(await candidateCount()).toBe(CANDIDATE_SOURCES.length)
  })

  it('invalid: an unknown source is refused with 400, and no candidate is created', async () => {
    for (const bad of ['Referral', 'facebook', 'x'.repeat(500)]) {
      const res = await upload(bad)
      expect(res.status, bad).toBe(400)
      expect(((await res.json()) as { error: string }).error, bad).toMatch(/source/i)
    }
    expect(await candidateCount()).toBe(0)
  })
})

describe('GET /api/analytics/sources', () => {
  it('happy path: per source, the candidates, the hires and the average score, largest first; no source last', async () => {
    await candidate('referral', 'hired', 90)
    await candidate('referral', 'new', 70)
    await candidate('linkedin', 'shortlisted', 60)
    await candidate('linkedin', 'rejected', null)
    await candidate('linkedin', 'new', 80)
    await candidate(null, 'new', 50)
    expect(await data('/api/analytics/sources')).toEqual([
      { source: 'linkedin', candidates: 3, hired: 0, avg_score: 70 },
      { source: 'referral', candidates: 2, hired: 1, avg_score: 80 },
      { source: null, candidates: 1, hired: 0, avg_score: 50 },
    ])
  })

  it('boundary: a failed upload is not a candidate; one still processing counts, without a score', async () => {
    await candidate('agency', 'new', 40)
    await candidate('agency', 'new', null, 'queued')
    await candidate('agency', 'hired', 99, 'error')
    expect(await data('/api/analytics/sources')).toEqual([{ source: 'agency', candidates: 2, hired: 0, avg_score: 40 }])
  })

  it("empty, and tenant: a new company has none, and sees none of another company's", async () => {
    await candidate('referral', 'hired', 90)
    const other = await seedCompanyAndRecruiter(env.DB)
    const theirs = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect(await data('/api/analytics/sources', theirs)).toEqual([])
  })
})

describe('GET /api/analytics/rounds', () => {
  async function feedbackOn(roundId: string | null, recommendation: string, interviewerId = recruiterId) {
    const candidateId = await insertCandidate(env.DB, companyId, jobId)
    const interviewId = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId }, { interview_type_id: roundId })
    const bearer = interviewerId === recruiterId ? token
      : await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    expect((await call('POST', `/api/interviews/${interviewId}/feedback`, { ...FEEDBACK, recommendation }, bearer)).status).toBe(201)
    return interviewId
  }

  it('happy path: per round in round order, the feedback sent and how much recommends hiring', async () => {
    const screen = await insertInterviewType(env.DB, companyId, 'Phone screen', 0)
    const onsite = await insertInterviewType(env.DB, companyId, 'Onsite', 1)
    await feedbackOn(onsite, 'strong_yes')
    await feedbackOn(screen, 'yes')
    await feedbackOn(screen, 'maybe')
    await feedbackOn(screen, 'strong_no')
    expect(await data('/api/analytics/rounds')).toEqual([
      { round_id: screen, round: 'Phone screen', feedback: 3, recommended: 1 },
      { round_id: onsite, round: 'Onsite', feedback: 1, recommended: 1 },
    ])
  })

  it('variant: two interviewers on one interview are two pieces of feedback; an interview with no round is listed last', async () => {
    const screen = await insertInterviewType(env.DB, companyId, 'Phone screen', 0)
    const id = await feedbackOn(screen, 'no')
    const second = await seedUser(env.DB, companyId, 'interviewer')
    await env.DB.prepare('UPDATE interviews SET interviewer_id = ? WHERE id = ?').bind(second, id).run()
    const theirs = await signTestToken(env.JWT_SECRET, { sub: second, company_id: companyId, role: 'interviewer' })
    expect((await call('POST', `/api/interviews/${id}/feedback`, { ...FEEDBACK, recommendation: 'yes' }, theirs)).status).toBe(201)
    await feedbackOn(null, 'yes')
    expect(await data('/api/analytics/rounds')).toEqual([
      { round_id: screen, round: 'Phone screen', feedback: 2, recommended: 1 },
      { round_id: null, round: null, feedback: 1, recommended: 1 },
    ])
  })

  it('rounds at the same position come in the order Settings shows them: oldest first', async () => {
    const later = await insertInterviewType(env.DB, companyId, 'Aptitude', 2)
    const earlier = await insertInterviewType(env.DB, companyId, 'Onsite', 2)
    await env.DB.prepare("UPDATE interview_types SET created_at = '2026-01-01 00:00:00' WHERE id = ?").bind(earlier).run()
    await env.DB.prepare("UPDATE interview_types SET created_at = '2026-06-01 00:00:00' WHERE id = ?").bind(later).run()
    await feedbackOn(later, 'yes')
    await feedbackOn(earlier, 'yes')
    expect((await data<{ round: string }[]>('/api/analytics/rounds')).map((r) => r.round)).toEqual(['Onsite', 'Aptitude'])
  })

  it('boundary: a round with interviews but no feedback yet is not listed', async () => {
    const screen = await insertInterviewType(env.DB, companyId, 'Phone screen', 0)
    await insertInterview(env.DB, { companyId, jobId, candidateId: await insertCandidate(env.DB, companyId, jobId), interviewerId: recruiterId }, { interview_type_id: screen })
    expect(await data('/api/analytics/rounds')).toEqual([])
  })

  it("empty, and tenant: another company's feedback and round names never show", async () => {
    const screen = await insertInterviewType(env.DB, companyId, 'Phone screen', 0)
    await feedbackOn(screen, 'yes')
    const other = await seedCompanyAndRecruiter(env.DB)
    const theirs = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect(await data('/api/analytics/rounds', theirs)).toEqual([])
    // A hand-made interview of the other company that points at this company's round: no name crosses over.
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId))).id
    const otherCand = await insertCandidate(env.DB, other.companyId, otherJob)
    const odd = await insertInterview(env.DB, { companyId: other.companyId, jobId: otherJob, candidateId: otherCand, interviewerId: other.recruiterId }, { interview_type_id: screen })
    expect((await call('POST', `/api/interviews/${odd}/feedback`, { ...FEEDBACK, recommendation: 'yes' }, theirs)).status).toBe(201)
    expect(await data('/api/analytics/rounds', theirs)).toEqual([{ round_id: null, round: null, feedback: 1, recommended: 1 }])
  })
})
