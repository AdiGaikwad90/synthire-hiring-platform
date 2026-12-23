import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { auditEvent, auditCandidate, FEED_ACTIONS } from '../../../src/db/queries/audit'
import type { Env } from '../../../src/types/bindings'
import {
  seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader, insertCandidate, insertInterview, seedUser, insertAuditEntry,
} from '../../setup/factories'

/**
 * SYN-056 — an audit log.
 *
 * Before: nothing recorded who changed a stage, scheduled an interview, sent
 * feedback or deleted a candidate. The dashboard feed read each candidate's
 * `updated_at`, so it showed one row per candidate — the latest — and no actor.
 *
 * Now each of those actions writes a row to `audit_log` (migration 0019) with
 * the actor and the time, and `GET /api/analytics/activity` reads the newest
 * 20 rows of the caller's company. The names come from joins at read time: a
 * deleted candidate's name is gone from the feed with the candidate.
 *
 * Case matrix: happy and variants per action below; boundary — the 20-row
 * limit and "no move, no row"; invalid input — a refused request writes no row
 * (400/422 here; 403 for an interviewer in role-scoping.test.ts); empty — a new
 * company's feed is []; tenant — another company's rows never show. Auth (401)
 * is in auth-matrix.test.ts.
 */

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
  await env.DB.prepare("UPDATE users SET name = 'Priya Shah' WHERE id = ?").bind(recruiterId).run()
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Platform Engineer' }))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId, 'Dana Cho')
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
  // Scheduling drains the email queue in waitUntil — a test must never send real email.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})
afterEach(() => fetchSpy.mockRestore())

async function call(method: string, path: string, body?: unknown, bearer = token, withEnv: Partial<Env> = {}) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...authHeader(bearer), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...env, ...withEnv } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

type Entry = { action: string; actor_id: string | null; candidate_id: string | null; job_id: string | null; from_stage: string | null; to_stage: string | null; created_at: string }
const entries = async (co = companyId) =>
  (await env.DB.prepare('SELECT action, actor_id, candidate_id, job_id, from_stage, to_stage, created_at FROM audit_log WHERE company_id = ? ORDER BY rowid')
    .bind(co).all<Entry>()).results

type Item = { id: string; action: string; actorName: string | null; candidateId: string | null; candidateName: string | null; jobTitle: string | null; fromStage: string | null; toStage: string | null; createdAt: string }
const feed = async (bearer = token) => {
  const res = await call('GET', '/api/analytics/activity', undefined, bearer)
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: Item[] }).data
}

const move = (status: string, id = candidateId) => call('PATCH', `/api/candidates/${id}`, { status })
const schedule = (interviewerId = recruiterId) =>
  call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, interviewer_id: interviewerId, scheduled_at: FUTURE })

describe('audit_log — a stage change (PATCH /api/candidates/:id)', () => {
  it('happy path: records the actor, the candidate, the job and both stages, at the time of the move', async () => {
    const before = new Date().toISOString()
    expect((await move('shortlisted')).status).toBe(200)
    const [e] = await entries()
    expect(e).toMatchObject({ action: 'stage_changed', actor_id: recruiterId, candidate_id: candidateId, job_id: jobId, from_stage: 'new', to_stage: 'shortlisted' })
    expect(e.created_at >= before && e.created_at <= new Date().toISOString(), e.created_at).toBe(true)
  })

  it('each move is its own row: the feed is a history, not the latest state', async () => {
    await move('shortlisted')
    await move('rejected')
    expect((await entries()).map((e) => [e.from_stage, e.to_stage])).toEqual([['new', 'shortlisted'], ['shortlisted', 'rejected']])
  })

  it('a candidate whose stored status is not a stage (an old row) is still recorded when moved', async () => {
    await env.DB.prepare("UPDATE candidates SET status = 'applied' WHERE id = ?").bind(candidateId).run()
    expect((await move('shortlisted')).status).toBe(200)
    expect((await entries()).map((e) => [e.from_stage, e.to_stage])).toEqual([['applied', 'shortlisted']])
  })

  it('boundary: moving to the stage it is already in is not a move, and writes no row', async () => {
    expect((await move('new')).status).toBe(200)
    expect(await entries()).toEqual([])
  })

  it('invalid: a refused stage (400, this route\'s validator) writes no row', async () => {
    expect((await move('not-a-stage')).status).toBe(400)
    expect(await entries()).toEqual([])
  })

  it("tenant: another company's candidate is 404 and writes no row in either company", async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId))).id
    const theirs = await insertCandidate(env.DB, other.companyId, otherJob)
    expect((await move('shortlisted', theirs)).status).toBe(404)
    expect([...await entries(), ...await entries(other.companyId)]).toEqual([])
  })
})

describe('audit_log — interviews', () => {
  it('scheduling records the interview and the move to Scheduled, both by the scheduler', async () => {
    expect((await schedule()).status).toBe(201)
    expect((await entries()).map((e) => [e.action, e.actor_id, e.candidate_id, e.job_id, e.from_stage, e.to_stage])).toEqual([
      ['interview_scheduled', recruiterId, candidateId, jobId, null, null],
      ['stage_changed', recruiterId, candidateId, jobId, 'new', 'scheduled'],
    ])
  })

  it('a candidate already past Scheduled is not moved, so only the interview is recorded', async () => {
    await env.DB.prepare("UPDATE candidates SET status = 'hired' WHERE id = ?").bind(candidateId).run()
    expect((await schedule()).status).toBe(201)
    expect((await entries()).map((e) => e.action)).toEqual(['interview_scheduled'])
  })

  it('feedback records the interviewer who sent it, and the move to Feedback', async () => {
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const interviewId = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId })
    await env.DB.prepare("UPDATE candidates SET status = 'scheduled' WHERE id = ?").bind(candidateId).run()
    const theirs = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    expect((await call('POST', `/api/interviews/${interviewId}/feedback`, GOOD_FEEDBACK, theirs)).status).toBe(201)
    expect((await entries()).map((e) => [e.action, e.actor_id, e.from_stage, e.to_stage])).toEqual([
      ['feedback_submitted', interviewerId, null, null],
      ['stage_changed', interviewerId, 'scheduled', 'feedback'],
    ])
  })

  it('invalid: feedback refused with 422 writes no row', async () => {
    const interviewId = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    expect((await call('POST', `/api/interviews/${interviewId}/feedback`, { ...GOOD_FEEDBACK, technical_score: 9 })).status).toBe(422)
    expect(await entries()).toEqual([])
  })
})

describe('audit_log — deleting a candidate', () => {
  it('records who deleted a candidate from which job; the feed no longer names the candidate anywhere', async () => {
    await move('shortlisted')
    expect((await call('DELETE', `/api/candidates/${candidateId}`, undefined, token, { RESUME_QUEUE: { send: async () => {} } as unknown as Queue })).status).toBe(200)
    expect((await entries()).at(-1)).toMatchObject({ action: 'candidate_deleted', actor_id: recruiterId, candidate_id: candidateId, job_id: jobId })
    // The candidate came from an upload: its "added" row stays in the feed after the delete, unnamed.
    await insertAuditEntry(env.DB, { companyId, actorId: recruiterId, candidateId, jobId, action: 'candidate_added', createdAt: '2026-01-01T00:00:00.000Z' })
    const items = await feed()
    expect(items.map((i) => i.action)).toEqual(['candidate_deleted', 'stage_changed', 'candidate_added'])
    expect(items.map((i) => i.candidateName)).toEqual([null, null, null])
    expect(JSON.stringify(items)).not.toContain('Dana Cho')
  })

  it('an unknown candidate is 404 and writes no row', async () => {
    expect((await call('DELETE', '/api/candidates/nobody')).status).toBe(404)
    expect(await entries()).toEqual([])
  })
})

describe('audit_log — a resume upload', () => {
  it('records who added the candidate; the feed shows it only once the resume is processed', async () => {
    const form = new FormData()
    form.append('jobId', jobId)
    form.append('file', new File([Uint8Array.from(atob('JVBERi0xLjQKJSVFT0YK'), (ch) => ch.charCodeAt(0))], 'r.pdf', { type: 'application/pdf' }))
    const ctx = createExecutionContext()
    const res = await worker.fetch(
      new Request('https://test.local/api/candidates/upload', { method: 'POST', body: form, headers: authHeader(token) }),
      { ...env, RESUME_QUEUE: { send: async () => {} } } as unknown as Env, ctx,
    )
    await waitOnExecutionContext(ctx)
    expect(res.status).toBe(202)
    const added = ((await res.json()) as { data: { candidateId: string } }).data.candidateId
    expect((await entries()).map((e) => [e.action, e.actor_id, e.candidate_id, e.job_id])).toEqual([['candidate_added', recruiterId, added, jobId]])

    expect(await feed()).toEqual([])
    await env.DB.prepare("UPDATE candidates SET processing_status = 'complete', name = 'Lee Park' WHERE id = ?").bind(added).run()
    expect((await feed()).map((i) => [i.action, i.actorName, i.candidateName, i.jobTitle])).toEqual([['candidate_added', 'Priya Shah', 'Lee Park', 'Platform Engineer']])
  })
})

describe('GET /api/analytics/activity — reads the audit log', () => {
  it('happy path: newest first, with the actor, candidate and job names', async () => {
    await move('shortlisted')
    await schedule()
    const items = await feed()
    expect(items.map((i) => [i.action, i.actorName, i.candidateName, i.jobTitle, i.fromStage, i.toStage])).toEqual([
      ['stage_changed', 'Priya Shah', 'Dana Cho', 'Platform Engineer', 'shortlisted', 'scheduled'],
      ['interview_scheduled', 'Priya Shah', 'Dana Cho', 'Platform Engineer', null, null],
      ['stage_changed', 'Priya Shah', 'Dana Cho', 'Platform Engineer', 'new', 'shortlisted'],
    ])
    expect(new Set(items.map((i) => i.id)).size).toBe(3)
  })

  it('empty: a company with no recorded action has an empty feed', async () => {
    expect(await feed()).toEqual([])
  })

  it('boundary: the newest 20 rows only', async () => {
    for (let i = 0; i < 21; i++) {
      await insertAuditEntry(env.DB, { companyId, candidateId, jobId, action: 'stage_changed', toStage: 'shortlisted', createdAt: `2026-12-01T10:00:${String(i).padStart(2, '0')}.000Z` })
    }
    const items = await feed()
    expect(items).toHaveLength(20)
    expect(items[0].createdAt).toBe('2026-12-01T10:00:20.000Z')
    expect(items.at(-1)!.createdAt).toBe('2026-12-01T10:00:01.000Z')
  })

  it("tenant: another company's rows never show, nor its names through a hand-made row", async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId, { title: 'B Secret Role' }))).id
    const theirs = await insertCandidate(env.DB, other.companyId, otherJob, 'B Secret Person')
    await insertAuditEntry(env.DB, { companyId: other.companyId, actorId: other.recruiterId, candidateId: theirs, jobId: otherJob, action: 'stage_changed', toStage: 'hired' })
    // A row of A that points into B: no name or title of B comes back.
    await insertAuditEntry(env.DB, { companyId, actorId: other.recruiterId, candidateId: theirs, jobId: otherJob, action: 'stage_changed', toStage: 'hired' })
    const items = await feed()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ actorName: null, candidateName: null, jobTitle: null })
  })

  it('an interviewer is refused (403) — the feed is company-wide', async () => {
    const theirs = await signTestToken(env.JWT_SECRET, { sub: await seedUser(env.DB, companyId, 'interviewer'), company_id: companyId, role: 'interviewer' })
    expect((await call('GET', '/api/analytics/activity', undefined, theirs)).status).toBe(403)
  })
})

describe('migration 0019 — the feed does not start empty', () => {
  it('backfills each processed candidate as added and, past New, as moved — without an actor', async () => {
    await env.DB.prepare("UPDATE candidates SET status = 'shortlisted', created_at = '2026-11-01 09:00:00', updated_at = '2026-11-02T10:00:00.000Z' WHERE id = ?").bind(candidateId).run()
    const fresh = await insertCandidate(env.DB, companyId, jobId, 'New Person')
    const failed = await insertCandidate(env.DB, companyId, jobId, 'Failed Person')
    await env.DB.prepare("UPDATE candidates SET processing_status = 'error' WHERE id = ?").bind(failed).run()

    const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith('0019'))!
    for (const q of migration.queries.filter((q) => /^\s*INSERT/i.test(q))) await env.DB.prepare(q).run()
    // Run twice: the backfill must not duplicate.
    for (const q of migration.queries.filter((q) => /^\s*INSERT/i.test(q))) await env.DB.prepare(q).run()

    const rows = await entries()
    const of = (id: string) => rows.filter((r) => r.candidate_id === id).map((r) => [r.action, r.actor_id, r.to_stage, r.created_at])
    expect(of(candidateId)).toEqual([
      ['candidate_added', null, null, '2026-11-01T09:00:00.000Z'],
      ['stage_changed', null, 'shortlisted', '2026-11-02T10:00:00.000Z'],
    ])
    expect(of(fresh).map((r) => r[0])).toEqual(['candidate_added'])
    expect(of(failed)).toEqual([])
  })
})

describe('auditEvent and the feed (SYN-172)', () => {
  const row = (id: string) => env.DB.prepare('SELECT * FROM audit_log WHERE target_id = ?').bind(id).all<Record<string, unknown>>().then((r) => r.results)

  it('auditEvent without a condition writes the row with its target and its detail as JSON', async () => {
    await auditEvent(env.DB, {
      companyId, actorId: recruiterId, action: 'job_changed', target: { type: 'job', id: jobId }, jobId, detail: { field: 'title', n: 2, gone: null },
    }).run()
    const [r] = await row(jobId)
    expect(r).toMatchObject({ company_id: companyId, actor_id: recruiterId, action: 'job_changed', target_type: 'job', target_id: jobId, job_id: jobId, candidate_id: null })
    expect(JSON.parse(r.detail as string)).toEqual({ field: 'title', n: 2, gone: null })
    // No detail given: NULL, not "null" or "{}".
    await auditEvent(env.DB, { companyId, actorId: null, action: 'job_deleted', target: { type: 'job', id: 'j-no-detail' } }).run()
    const [n] = await row('j-no-detail')
    expect(n).toMatchObject({ actor_id: null, detail: null })
  })

  it('auditEvent with a condition that holds writes the row; with one that does not, nothing', async () => {
    const e = (id: string) => ({ companyId, actorId: recruiterId, action: 'role_changed' as const, target: { type: 'user' as const, id } })
    await auditEvent(env.DB, e('u-holds'), { sql: 'EXISTS (SELECT 1 FROM users WHERE id = ? AND company_id = ?)', binds: [recruiterId, companyId] }).run()
    await auditEvent(env.DB, e('u-fails'), { sql: 'EXISTS (SELECT 1 FROM users WHERE id = ? AND company_id = ?)', binds: [recruiterId, 'other-company'] }).run()
    expect(await row('u-holds')).toHaveLength(1)
    expect(await row('u-fails')).toHaveLength(0)
  })

  it('the feed actions are exactly the five actions on a candidate, written out', () => {
    // Not a slice of AUDIT_ACTIONS: a name added to that list at the front must not slip into the feed.
    expect(FEED_ACTIONS).toEqual(['candidate_added', 'stage_changed', 'interview_scheduled', 'feedback_submitted', 'candidate_deleted'])
  })

  it('the dashboard feed shows the five candidate actions only: a role_changed row is not in it', async () => {
    await insertAuditEntry(env.DB, { companyId, action: 'role_changed', actorId: recruiterId, targetType: 'user', targetId: recruiterId })
    await insertAuditEntry(env.DB, { companyId, action: 'job_created', actorId: recruiterId, jobId, targetType: 'job', targetId: jobId })
    await insertAuditEntry(env.DB, { companyId, action: 'feedback_submitted', actorId: recruiterId, candidateId, jobId })
    expect((await feed()).map((i) => i.action)).toEqual(['feedback_submitted'])
  })

  it('auditCandidate still writes the row the feed reads, now with its target', async () => {
    await auditCandidate(env.DB, 'feedback_submitted', { companyId, actorId: recruiterId, candidateId }).run()
    const [r] = await row(candidateId)
    expect(r).toMatchObject({ action: 'feedback_submitted', target_type: 'candidate', target_id: candidateId, candidate_id: candidateId, job_id: jobId })
    expect((await feed()).map((i) => [i.action, i.candidateName])).toEqual([['feedback_submitted', 'Dana Cho']])
  })
})
