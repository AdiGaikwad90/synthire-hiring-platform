import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob, getJob } from '../../../src/db/queries/jobs'
import { auditEvent, auditCandidate, FEED_ACTIONS } from '../../../src/db/queries/audit'
import type { Env } from '../../../src/types/bindings'
import {
  seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader, insertCandidate, insertInterview, seedUser, insertAuditEntry, testId,
} from '../../setup/factories'
import { racing } from '../../setup/racing'
import { jdParseKvKey, pendingJdKey, type JdParseRecord } from '../../../src/services/jd/attachment'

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

/**
 * SYN-172 — rows for what exists: jobs, interview changes and invitations.
 *
 * Every row is in the batch of its change, before it, on the change's own
 * condition: the row exists if and only if the change happened. So of two
 * requests at once only the one whose change happened has a row, and a row
 * that cannot be written fails the change with it.
 *
 * Case matrix: happy — one test per action; variants — an invitation made by
 * scheduling, an invitation sent again, fields and a JD file in one PATCH;
 * boundary — a PATCH that changes nothing; invalid — a refused delete, cancel
 * or second withdrawal, and a change that loses a race, writes no row; error
 * contract — a row that cannot be written is a 500 and no change; tenant and
 * 401/403 — role-scoping.test.ts and auth-matrix.test.ts.
 */
describe('audit_log — jobs, interview changes and invitations (SYN-172)', () => {
  type Row = { company_id: string; actor_id: string | null; action: string; target_type: string | null; target_id: string | null; candidate_id: string | null; job_id: string | null; detail: unknown }
  /** The rows about one thing, oldest first, with `detail` parsed. */
  const rowsAbout = async (targetId: string) =>
    (await env.DB.prepare('SELECT company_id, actor_id, action, target_type, target_id, candidate_id, job_id, detail FROM audit_log WHERE target_id = ? ORDER BY rowid')
      .bind(targetId).all<Row & { detail: string | null }>()).results.map((r) => ({ ...r, detail: r.detail === null ? null : JSON.parse(r.detail) }))
  const total = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log').first<number>('n'))!
  const idOf = async (res: Response) => ((await res.json()) as { data: { id: string } }).data.id
  const about = (type: string, id: string) => ({ company_id: companyId, target_type: type, target_id: id })

  const newAddress = () => `${testId('invitee')}@example.com`
  const inviteVia = (email: string) => call('POST', '/api/team/invitations', { email })
  /** The token of the newest invitation link queued for an address. */
  const linkToken = async (email: string) => {
    const r = await env.DB.prepare("SELECT template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'team_invite' ORDER BY rowid DESC LIMIT 1")
      .bind(email).first<{ template_data: string }>()
    return (JSON.parse(r!.template_data) as { inviteUrl: string }).inviteUrl.split('/invite/')[1]
  }
  const accept = (inviteToken: string, withEnv: Partial<Env> = {}) =>
    call('POST', '/api/auth/accept-invite', { token: inviteToken, name: 'Lee Park', password: 'correct horse battery' }, token, withEnv)

  it('POST /api/jobs records job_created by the caller, about the new job', async () => {
    const res = await call('POST', '/api/jobs', { title: 'Data Engineer' })
    expect(res.status).toBe(201)
    const id = await idOf(res)
    expect(await rowsAbout(id)).toEqual([{ ...about('job', id), actor_id: recruiterId, action: 'job_created', candidate_id: null, job_id: id, detail: null }])
  })

  it('PATCH /api/jobs/:id records job_changed with the fields that really changed, in the order of the schema', async () => {
    const stored = (await getJob(env.DB, jobId, companyId))!
    // Sent in another order, and with three fields at the value they already have.
    const res = await call('PATCH', `/api/jobs/${jobId}`, {
      status: 'paused', required_skills: stored.required_skills, scoring_dimensions: stored.scoring_dimensions, employment_type: stored.employment_type, title: 'Staff Platform Engineer',
    })
    expect(res.status).toBe(200)
    expect(await rowsAbout(jobId)).toEqual([{ ...about('job', jobId), actor_id: recruiterId, action: 'job_changed', candidate_id: null, job_id: jobId, detail: { fields: 'title,status' } }])
  })

  describe('a PATCH that sends an empty text for a field the job does not have (the edit form does)', () => {
    const bare = async () => (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Bare Opening', location: 'Oslo' }))).id
    const row = (id: string, fields: string) => [{ ...about('job', id), actor_id: recruiterId, action: 'job_changed', candidate_id: null, job_id: id, detail: { fields } }]

    it('names only the fields that changed', async () => {
      const id = await bare()
      const res = await call('PATCH', `/api/jobs/${id}`, { title: 'Renamed Opening', location: 'Bergen', description: '', salary_range: '' })
      expect(res.status).toBe(200)
      expect(await rowsAbout(id)).toEqual(row(id, 'title,location'))
    })

    it('empty against nothing and nothing else: no row', async () => {
      const id = await bare()
      const before = await total()
      expect((await call('PATCH', `/api/jobs/${id}`, { description: '', salary_range: '' })).status).toBe(200)
      expect(await total()).toBe(before)
    })

    it('text cleared to empty is still a change', async () => {
      const id = (await createJob(env.DB, makeJobData(companyId, recruiterId, { description: 'Build things' }))).id
      expect((await call('PATCH', `/api/jobs/${id}`, { description: '' })).status).toBe(200)
      expect(await rowsAbout(id)).toEqual(row(id, 'description'))
    })

    it('education_requirement null: a change against a stored value, none against a stored null', async () => {
      const set = (await createJob(env.DB, makeJobData(companyId, recruiterId, { education_requirement: 'masters' }))).id
      expect((await call('PATCH', `/api/jobs/${set}`, { education_requirement: null })).status).toBe(200)
      expect(await rowsAbout(set)).toEqual(row(set, 'education_requirement'))
      const none = await bare()
      const before = await total()
      expect((await call('PATCH', `/api/jobs/${none}`, { education_requirement: null })).status).toBe(200)
      expect(await total()).toBe(before)
    })
  })

  describe('a PATCH that attaches a job description file', () => {
    /** A parsed JD upload of this company, as POST /api/jobs/parse-jd leaves it; without its file when `file` is false (expired). */
    const pendingJd = async (parseId: string, file = true) => {
      const pendingKey = pendingJdKey(companyId, parseId, 'pdf')
      if (file) await env.RESUME_BUCKET.put(pendingKey, new Uint8Array([0x25, 0x50, 0x44, 0x46]), { httpMetadata: { contentType: 'application/pdf' } })
      await env.KV_CACHE.put(jdParseKvKey(parseId), JSON.stringify({ status: 'done', companyId, pendingKey, ext: 'pdf' } satisfies JdParseRecord))
      return parseId
    }
    const changed = (fields: string) => [{ ...about('job', jobId), actor_id: recruiterId, action: 'job_changed', candidate_id: null, job_id: jobId, detail: { fields } }]
    const patch = async (body: Record<string, unknown>) => {
      const res = await call('PATCH', `/api/jobs/${jobId}`, body)
      expect(res.status).toBe(200)
      return ((await res.json()) as { data: { jd_attached: boolean } }).data.jd_attached
    }

    it('a new file and nothing else: one row, with the field "jd"', async () => {
      expect(await patch({ jd_parse_id: await pendingJd('11111111-2222-4333-8444-000000000001') })).toBe(true)
      expect(await rowsAbout(jobId)).toEqual(changed('jd'))
    })

    it('a field and a new file: two changes, two rows — the fields, then "jd"', async () => {
      expect(await patch({ jd_parse_id: await pendingJd('11111111-2222-4333-8444-000000000002'), title: 'Staff Platform Engineer' })).toBe(true)
      expect(await rowsAbout(jobId)).toEqual([...changed('title'), ...changed('jd')])
    })

    it('a pending file that expired, and nothing else changed: no row', async () => {
      const before = await total()
      expect(await patch({ jd_parse_id: await pendingJd('11111111-2222-4333-8444-000000000003', false) })).toBe(false)
      expect(await total()).toBe(before)
    })
  })

  it('DELETE /api/jobs/:id records job_deleted with the title the job had', async () => {
    const empty = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Old Opening' }))).id
    expect((await call('DELETE', `/api/jobs/${empty}`)).status).toBe(200)
    expect(await rowsAbout(empty)).toEqual([{ ...about('job', empty), actor_id: recruiterId, action: 'job_deleted', candidate_id: null, job_id: empty, detail: { title: 'Old Opening' } }])
  })

  it('a cancel records interview_cancelled and a move interview_moved, each about the interview, with its candidate and job', async () => {
    const cancelled = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    const moved = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    expect((await call('POST', `/api/interviews/${cancelled}/cancel`)).status).toBe(200)
    expect((await call('POST', `/api/interviews/${moved}/reschedule`, { scheduled_at: FUTURE })).status).toBe(200)
    const row = { actor_id: recruiterId, candidate_id: candidateId, job_id: jobId, detail: null }
    expect(await rowsAbout(cancelled)).toEqual([{ ...about('interview', cancelled), ...row, action: 'interview_cancelled' }])
    expect(await rowsAbout(moved)).toEqual([{ ...about('interview', moved), ...row, action: 'interview_moved' }])
  })

  it('an invitation records invitation_sent by the inviter, with the address and the role — from the team page and from scheduling', async () => {
    const email = newAddress()
    const res = await inviteVia(email)
    expect(res.status).toBe(201)
    const id = await idOf(res)
    const sent = { actor_id: recruiterId, action: 'invitation_sent', candidate_id: null, job_id: null }
    expect(await rowsAbout(id)).toEqual([{ ...about('invitation', id), ...sent, detail: { email, role: 'interviewer' } }])

    // Scheduling with someone not on the team invites them: the scheduler is the actor.
    const scheduler = await seedUser(env.DB, companyId, 'recruiter')
    const theirs = await signTestToken(env.JWT_SECRET, { sub: scheduler, company_id: companyId, role: 'recruiter' })
    const outsider = newAddress()
    expect((await call('POST', '/api/interviews', { candidate_id: candidateId, job_id: jobId, interviewer_email: outsider, scheduled_at: FUTURE }, theirs)).status).toBe(201)
    const invitation = (await env.DB.prepare('SELECT id FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, outsider).first<string>('id'))!
    expect(await rowsAbout(invitation)).toEqual([{ ...about('invitation', invitation), ...sent, actor_id: scheduler, detail: { email: outsider, role: 'interviewer' } }])
  })

  it('DELETE /api/team/invitations/:id records invitation_withdrawn with the address', async () => {
    const email = newAddress()
    const id = await idOf(await inviteVia(email))
    expect((await call('DELETE', `/api/team/invitations/${id}`)).status).toBe(200)
    expect((await rowsAbout(id)).at(-1)).toEqual({ ...about('invitation', id), actor_id: recruiterId, action: 'invitation_withdrawn', candidate_id: null, job_id: null, detail: { email } })
  })

  it('accepting records invitation_accepted, with the new user as the actor', async () => {
    const email = newAddress()
    const id = await idOf(await inviteVia(email))
    const res = await accept(await linkToken(email))
    expect(res.status).toBe(201)
    const newUser = ((await res.json()) as { data: { user: { id: string } } }).data.user.id
    expect((await rowsAbout(id)).at(-1)).toEqual({ ...about('invitation', id), actor_id: newUser, action: 'invitation_accepted', candidate_id: null, job_id: null, detail: { email, role: 'interviewer' } })
  })

  it('a PATCH that changes nothing, a refused delete (409) and a refused cancel (409) write no row', async () => {
    const stored = (await getJob(env.DB, jobId, companyId))!
    const before = await total()
    expect((await call('PATCH', `/api/jobs/${jobId}`, {})).status).toBe(200)
    expect((await call('PATCH', `/api/jobs/${jobId}`, {
      title: stored.title, status: stored.status, required_skills: stored.required_skills, min_years_experience: stored.min_years_experience,
      education_requirement: null, scoring_dimensions: stored.scoring_dimensions,
    })).status).toBe(200)
    // The job has a candidate, so it cannot be deleted.
    expect((await call('DELETE', `/api/jobs/${jobId}`)).status).toBe(409)
    const over = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId }, { status: 'cancelled' })
    expect((await call('POST', `/api/interviews/${over}/cancel`)).status).toBe(409)
    expect(await total()).toBe(before)
  })

  // The row is in the batch of its change, on the change's own condition: a change that loses
  // to another request landing between the route's read and its batch writes no row.
  it('a cancel that loses to another cancel is 409, and the interview has one row', async () => {
    const id = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    const res = await call('POST', `/api/interviews/${id}/cancel`, undefined, token,
      racing(async () => expect((await call('POST', `/api/interviews/${id}/cancel`)).status).toBe(200)))
    expect(res.status).toBe(409)
    expect((await rowsAbout(id)).map((r) => r.action)).toEqual(['interview_cancelled'])
  })

  it('a move that loses to another move is 409, and the interview has one row', async () => {
    const id = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    const res = await call('POST', `/api/interviews/${id}/reschedule`, { scheduled_at: FUTURE }, token,
      racing(async () => expect((await call('POST', `/api/interviews/${id}/reschedule`, { scheduled_at: '2030-07-01T09:00:00.000Z' })).status).toBe(200)))
    expect(res.status).toBe(409)
    expect((await rowsAbout(id)).map((r) => r.action)).toEqual(['interview_moved'])
  })

  it('a delete that loses to an upload landing before its batch is 409, and writes no row', async () => {
    const empty = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
    const res = await call('DELETE', `/api/jobs/${empty}`, undefined, token, racing(() => insertCandidate(env.DB, companyId, empty)))
    expect(res.status).toBe(409)
    expect(await rowsAbout(empty)).toEqual([])
  })

  it('a PATCH on a job deleted between the read and the batch is 404, and writes no row', async () => {
    const empty = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
    const res = await call('PATCH', `/api/jobs/${empty}`, { title: 'Renamed' }, token,
      racing(() => env.DB.prepare('DELETE FROM jobs WHERE id = ?').bind(empty).run()))
    expect(res.status).toBe(404)
    expect(await rowsAbout(empty)).toEqual([])
  })

  it('a withdrawn invitation that was withdrawn already (404) writes no second row', async () => {
    const id = await idOf(await inviteVia(newAddress()))
    expect((await call('DELETE', `/api/team/invitations/${id}`)).status).toBe(200)
    const before = await total()
    expect((await call('DELETE', `/api/team/invitations/${id}`)).status).toBe(404)
    expect(await total()).toBe(before)

    // Two withdrawals at once: both find it pending, one changes it — one row.
    const raced = await idOf(await inviteVia(newAddress()))
    const res = await call('DELETE', `/api/team/invitations/${raced}`, undefined, token,
      racing(async () => expect((await call('DELETE', `/api/team/invitations/${raced}`)).status).toBe(200)))
    expect(res.status).toBe(404)
    expect((await rowsAbout(raced)).map((r) => r.action)).toEqual(['invitation_sent', 'invitation_withdrawn'])
  })

  it('an accept that loses its claim writes no row', async () => {
    // Expired while the password was hashed: no account, no row.
    const email = newAddress()
    const id = await idOf(await inviteVia(email))
    const before = await total()
    const late = await accept(await linkToken(email), racing(() =>
      env.DB.prepare("UPDATE invitations SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(id).run()))
    expect(late.status).toBe(410)
    expect(await total()).toBe(before)

    // Accepted by another request meanwhile: one account, one row — the other request's.
    const twice = newAddress()
    const twiceId = await idOf(await inviteVia(twice))
    const link = await linkToken(twice)
    let first: Response | undefined
    const second = await accept(link, racing(async () => { first = await accept(link) }))
    expect(first!.status).toBe(201)
    expect([409, 410]).toContain(second.status)
    const winner = ((await first!.json()) as { data: { user: { id: string } } }).data.user.id
    expect((await rowsAbout(twiceId)).filter((r) => r.action === 'invitation_accepted').map((r) => r.actor_id)).toEqual([winner])
  })

  it('an invitation sent again writes a second invitation_sent row with the same target', async () => {
    const email = newAddress()
    const id = await idOf(await inviteVia(email))
    expect(await idOf(await inviteVia(email))).toBe(id)
    const sent = { ...about('invitation', id), actor_id: recruiterId, action: 'invitation_sent', candidate_id: null, job_id: null, detail: { email, role: 'interviewer' } }
    expect(await rowsAbout(id)).toEqual([sent, sent])
  })

  it('two first invitations of one address at once: both rows name the one invitation that exists', async () => {
    // Both requests find no invitation; the other one writes first, and this one's upsert replaces its row.
    const email = newAddress()
    let first: Response | undefined
    const second = await call('POST', '/api/team/invitations', { email }, token, racing(async () => { first = await inviteVia(email) }))
    expect([first!.status, second.status]).toEqual([201, 201])
    const ids = (await env.DB.prepare('SELECT id FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, email).all<{ id: string }>()).results.map((r) => r.id)
    expect(ids).toHaveLength(1)
    expect([await idOf(first!), await idOf(second)]).toEqual([ids[0], ids[0]])
    const sent = (await env.DB.prepare("SELECT target_id FROM audit_log WHERE company_id = ? AND action = 'invitation_sent'").bind(companyId).all<{ target_id: string }>()).results
    expect(sent.map((r) => r.target_id)).toEqual([ids[0], ids[0]])
  })

  it('a row never holds the invitation token or its hash', async () => {
    const email = newAddress()
    const secrets: string[] = []
    const keep = async () => {
      secrets.push(await linkToken(email))
      secrets.push((await env.DB.prepare('SELECT token_hash FROM invitations WHERE company_id = ? AND email = ?').bind(companyId, email).first<string>('token_hash'))!)
    }
    await inviteVia(email)
    await keep()
    await inviteVia(email)
    await keep()
    expect((await accept(secrets[2])).status).toBe(201)
    const withdrawn = await idOf(await inviteVia(newAddress()))
    await call('DELETE', `/api/team/invitations/${withdrawn}`)

    const rows = (await env.DB.prepare('SELECT * FROM audit_log WHERE company_id = ?').bind(companyId).all()).results
    expect(rows.map((r) => r.action).sort()).toEqual(['invitation_accepted', 'invitation_sent', 'invitation_sent', 'invitation_sent', 'invitation_withdrawn'])
    const text = JSON.stringify(rows)
    for (const s of new Set(secrets)) expect(text, 'a token or a hash is in an audit row').not.toContain(s)
    expect(text).not.toContain('/invite/')
  })

  it('a job or interview change whose row cannot be written fails (500), and the change did not happen', async () => {
    const empty = (await createJob(env.DB, makeJobData(companyId, recruiterId))).id
    const a = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    const b = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    const interview = (id: string) => env.DB.prepare('SELECT status, scheduled_at FROM interviews WHERE id = ?').bind(id).first()
    const [beforeA, beforeB] = [await interview(a), await interview(b)]
    const jobs = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM jobs WHERE company_id = ?').bind(companyId).first<number>('n'))!
    const jobCount = await jobs()
    const title = (await getJob(env.DB, jobId, companyId))!.title

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await env.DB.prepare("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'simulated audit failure'); END").run()
    try {
      expect((await call('POST', '/api/jobs', { title: 'Data Engineer' })).status, 'POST /api/jobs').toBe(500)
      expect((await call('PATCH', `/api/jobs/${jobId}`, { title: 'Senior Data Engineer' })).status, 'PATCH').toBe(500)
      expect((await call('DELETE', `/api/jobs/${empty}`)).status, 'DELETE').toBe(500)
      expect((await call('POST', `/api/interviews/${a}/cancel`)).status, 'cancel').toBe(500)
      expect((await call('POST', `/api/interviews/${b}/reschedule`, { scheduled_at: FUTURE })).status, 'reschedule').toBe(500)
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_audit').run()
      errors.mockRestore()
    }
    expect(await jobs(), 'a job was created').toBe(jobCount)
    expect((await getJob(env.DB, jobId, companyId))!.title, 'the job was changed').toBe(title)
    expect(await getJob(env.DB, empty, companyId), 'the job was deleted').not.toBeNull()
    expect(await interview(a), 'the interview was cancelled').toEqual(beforeA)
    expect(await interview(b), 'the interview was moved').toEqual(beforeB)
  })
})

/**
 * SYN-172 — an admin reads the audit log: GET /api/audit-log.
 *
 * The route decides from the caller's ROW, not from the token (P1): an admin
 * removed or demoted is refused at the next request, not when the token runs
 * out. Order of answers: no token 401 → a row gone, removed or of another
 * company 401 → a stored role without audit.read 403 → the query's 422.
 *
 * Case matrix: happy — the rows with their names joined; variants — a user, an
 * invitation and a candidate target, a detail; boundary — limit=1, limit=100,
 * three rows at one time, a page past the end, page=10000; invalid — 422 with
 * Zod detail; empty — a company with no row; error contract — 401 and 403 with
 * the error body, before the validator; tenant — another company's rows and
 * names. Review Focus 4 — a target gone, a detail that is not a JSON object, an
 * action this code does not know.
 */
describe('GET /api/audit-log — an admin reads the log (SYN-172)', () => {
  type AuditItem = {
    id: string; action: string; actorId: string | null; actorName: string | null
    targetType: string | null; targetId: string | null; targetName: string | null
    candidateId: string | null; candidateName: string | null; jobId: string | null; jobTitle: string | null
    fromStage: string | null; toStage: string | null; detail: Record<string, unknown> | null; createdAt: string
  }
  type Page = { items: AuditItem[]; pagination: { total: number; page: number; limit: number; pages: number; has_more: boolean } }

  const ENDED = 'Your session has ended. Sign in again.'
  const FORBIDDEN = 'Forbidden: insufficient permissions'

  let adminId: string
  let adminToken: string
  beforeEach(async () => {
    adminId = await seedUser(env.DB, companyId, 'admin', { name: 'Sam Lee' })
    adminToken = await signTestToken(env.JWT_SECRET, { sub: adminId, company_id: companyId, role: 'admin' })
  })

  const get = (query = '', bearer = adminToken) => call('GET', `/api/audit-log${query}`, undefined, bearer)
  const page = async (query = '', bearer = adminToken) => {
    const res = await get(query, bearer)
    expect(res.status, query).toBe(200)
    return ((await res.json()) as { data: Page }).data
  }
  /** A refusal: the status and the standard error body, with no data. */
  const refused = async (res: Response, status: number, error: string) => {
    expect(res.status).toBe(status)
    expect(await res.json()).toMatchObject({ success: false, data: null, error })
  }
  const aRow = () => insertAuditEntry(env.DB, { companyId, actorId: recruiterId, action: 'job_created', targetType: 'job', targetId: jobId, jobId })

  it('an admin gets the company\'s rows, newest first, with names joined', async () => {
    const memberId = await seedUser(env.DB, companyId, 'interviewer', { name: 'Ana Ruiz' })
    await insertAuditEntry(env.DB, {
      companyId, actorId: recruiterId, action: 'stage_changed', targetType: 'candidate', targetId: candidateId, candidateId, jobId,
      fromStage: 'new', toStage: 'shortlisted', createdAt: '2026-12-01T09:00:00.000Z',
    })
    await insertAuditEntry(env.DB, {
      companyId, actorId: adminId, action: 'role_changed', targetType: 'user', targetId: memberId,
      detail: JSON.stringify({ from: 'interviewer', to: 'recruiter' }), createdAt: '2026-12-01T10:00:00.000Z',
    })
    const invited = await insertAuditEntry(env.DB, {
      companyId, actorId: adminId, action: 'invitation_sent', targetType: 'invitation', targetId: 'inv-1',
      detail: JSON.stringify({ email: 'a@b.co', role: 'admin' }), createdAt: '2026-12-01T11:00:00.000Z',
    })

    const data = await page()
    expect(data.pagination).toEqual({ total: 3, page: 1, limit: 50, pages: 1, has_more: false })
    expect(data.items.map((i) => [i.action, i.actorName, i.targetName, i.candidateName, i.jobTitle, i.fromStage, i.toStage, i.detail])).toEqual([
      ['invitation_sent', 'Sam Lee', null, null, null, null, null, { email: 'a@b.co', role: 'admin' }],
      ['role_changed', 'Sam Lee', 'Ana Ruiz', null, null, null, null, { from: 'interviewer', to: 'recruiter' }],
      ['stage_changed', 'Priya Shah', null, 'Dana Cho', 'Platform Engineer', 'new', 'shortlisted', null],
    ])
    // Every field of the contract, on one row.
    expect(data.items[0]).toEqual({
      id: invited, action: 'invitation_sent', actorId: adminId, actorName: 'Sam Lee', targetType: 'invitation', targetId: 'inv-1', targetName: null,
      candidateId: null, candidateName: null, jobId: null, jobTitle: null, fromStage: null, toStage: null,
      detail: { email: 'a@b.co', role: 'admin' }, createdAt: '2026-12-01T11:00:00.000Z',
    })
  })

  it('limit=1 and limit=100 page cleanly; a row is never on two pages; total counts all', async () => {
    // Three rows at one time: rowid breaks the tie, so every request has the same order.
    const ids: string[] = []
    for (const at of ['2026-12-01T09:00:00.000Z', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z']) {
      ids.push(await insertAuditEntry(env.DB, { companyId, actorId: adminId, action: 'job_created', targetType: 'job', targetId: jobId, jobId, createdAt: at }))
    }
    const newestFirst = [ids[4], ids[3], ids[2], ids[1], ids[0]]

    const all = await page('?limit=100')
    expect(all.items.map((i) => i.id)).toEqual(newestFirst)
    expect(all.pagination).toEqual({ total: 5, page: 1, limit: 100, pages: 1, has_more: false })

    const seen: string[] = []
    for (let n = 1; n <= 5; n++) {
      const one = await page(`?limit=1&page=${n}`)
      expect(one.pagination).toEqual({ total: 5, page: n, limit: 1, pages: 5, has_more: n < 5 })
      seen.push(...one.items.map((i) => i.id))
    }
    expect(seen).toEqual(newestFirst)

    // Past the end, up to the last page the route takes: no row, the same total.
    for (const p of [6, 10_000]) expect(await page(`?limit=1&page=${p}`)).toMatchObject({ items: [], pagination: { total: 5, page: p, has_more: false } })
  })

  it('an empty log answers 200 with no items', async () => {
    expect(await page()).toEqual({ items: [], pagination: { total: 0, page: 1, limit: 50, pages: 0, has_more: false } })
  })

  it('limit=0, limit=101, page=0 and page=abc are 422', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})   // zv logs each 422
    try {
      for (const [query, field] of [['?limit=0', 'limit'], ['?limit=101', 'limit'], ['?page=0', 'page'], ['?page=abc', 'page']]) {
        const res = await get(query)
        expect(res.status, query).toBe(422)
        const body = (await res.json()) as { success: boolean; data: unknown; error: string; details: { fieldErrors: Record<string, string[]> } }
        expect(body, query).toMatchObject({ success: false, data: null, error: 'Validation failed' })
        expect(Object.keys(body.details.fieldErrors), query).toEqual([field])
      }
    } finally {
      errors.mockRestore()
    }
  })

  it('a recruiter and an interviewer are 403; no token is 401', async () => {
    await aRow()
    const interviewer = await seedUser(env.DB, companyId, 'interviewer')
    const theirs = await signTestToken(env.JWT_SECRET, { sub: interviewer, company_id: companyId, role: 'interviewer' })
    for (const bearer of [token, theirs]) {
      // Refused before the validator: a malformed query is a 403 too, never a 422 that shows the schema.
      for (const query of ['', '?limit=0']) await refused(await get(query, bearer), 403, FORBIDDEN)
    }
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request('https://test.local/api/audit-log'), env as unknown as Env, ctx)
    await waitOnExecutionContext(ctx)
    await refused(res, 401, 'Missing authorization token')
  })

  it('a token that says admin for a user whose row says recruiter is 403 (P1)', async () => {
    await aRow()
    expect((await get()).status).toBe(200)
    // Demoted after the token was signed: the token still says admin for up to 15 minutes.
    await env.DB.prepare("UPDATE users SET role = 'recruiter' WHERE id = ?").bind(adminId).run()
    for (const query of ['', '?limit=0']) await refused(await get(query), 403, FORBIDDEN)
  })

  it('a token that says recruiter for a user whose row says admin is 200 with the rows (P1)', async () => {
    const id = await aRow()
    await refused(await get('', token), 403, FORBIDDEN)
    // Promoted after the token was signed — the deploy-day case: migration 0025 made the oldest recruiter admin.
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?").bind(recruiterId).run()
    expect((await page('', token)).items.map((i) => i.id)).toEqual([id])
  })

  it('a token of an admin whose row is removed is 401 (P1)', async () => {
    await aRow()
    expect((await get()).status).toBe(200)
    await env.DB.prepare("UPDATE users SET status = 'removed', removed_at = ? WHERE id = ?").bind(new Date().toISOString(), adminId).run()
    for (const query of ['', '?limit=0']) await refused(await get(query), 401, ENDED)
  })

  it('a token whose user is gone, or whose company is not the row\'s, is 401 (P1)', async () => {
    await aRow()
    const other = await seedCompanyAndRecruiter(env.DB)
    const elsewhere = await seedUser(env.DB, other.companyId, 'admin')
    // No such user; a user of B with a token that says A; a user of A with a token that says B.
    for (const [sub, co] of [['no-such-user', companyId], [elsewhere, companyId], [adminId, other.companyId]]) {
      const stale = await signTestToken(env.JWT_SECRET, { sub, company_id: co, role: 'admin' })
      await refused(await get('', stale), 401, ENDED)
    }
  })

  it('the floor is the router\'s: a path not registered under it is 403 for a recruiter and 404 for an admin', async () => {
    await refused(await get('/anything', token), 403, FORBIDDEN)
    expect((await get('/anything')).status).toBe(404)
  })

  it('another company\'s rows are never in the answer, and a name is never joined from another company', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId, { title: 'B Secret Role' }))).id
    const theirCandidate = await insertCandidate(env.DB, other.companyId, otherJob, 'B Secret Person')
    const theirMember = await seedUser(env.DB, other.companyId, 'interviewer', { name: 'B Secret Member' })
    const theirAdmin = await seedUser(env.DB, other.companyId, 'admin', { name: 'B Secret Actor' })
    const intoB = { actorId: theirAdmin, action: 'role_changed', targetType: 'user', targetId: theirMember, candidateId: theirCandidate, jobId: otherJob }
    await insertAuditEntry(env.DB, { ...intoB, companyId: other.companyId, detail: JSON.stringify({ from: 'interviewer', to: 'admin' }) })
    // A row of A whose every id points into B: no name or title of B comes back.
    const ours = await insertAuditEntry(env.DB, { ...intoB, companyId })

    const data = await page()
    expect(data.pagination.total).toBe(1)
    expect(data.items.map((i) => i.id)).toEqual([ours])
    expect(data.items[0]).toMatchObject({ actorName: null, targetName: null, candidateName: null, jobTitle: null, detail: null })
    expect(JSON.stringify(data)).not.toContain('B Secret')

    // B's admin reads B's row only.
    const theirToken = await signTestToken(env.JWT_SECRET, { sub: theirAdmin, company_id: other.companyId, role: 'admin' })
    expect((await page('', theirToken)).items.map((i) => [i.actorName, i.targetName, i.candidateName, i.jobTitle]))
      .toEqual([['B Secret Actor', 'B Secret Member', 'B Secret Person', 'B Secret Role']])
  })

  it('a row whose target is gone, and one whose detail is not JSON, are listed with nulls (Review Focus 4)', async () => {
    await insertAuditEntry(env.DB, {
      companyId, actorId: 'gone-user', action: 'member_removed', targetType: 'user', targetId: 'gone-member',
      candidateId: 'gone-candidate', jobId: 'gone-job', createdAt: '2026-12-01T09:00:00.000Z',
    })
    // Not a JSON object: invalid JSON, a string, an array, a number, null, a boolean, cut JSON.
    const odd = ['not json', '"a string"', '[1,2]', '42', 'null', 'true', '{"from":']
    for (const [i, detail] of odd.entries()) {
      await insertAuditEntry(env.DB, { companyId, actorId: adminId, action: 'role_changed', targetType: 'user', targetId: adminId, detail, createdAt: `2026-12-01T10:00:0${i}.000Z` })
    }
    // An action this release does not know: a later one wrote it.
    await insertAuditEntry(env.DB, { companyId, action: 'something_new', createdAt: '2026-12-01T11:00:00.000Z' })

    const data = await page()
    expect(data.pagination.total).toBe(odd.length + 2)
    expect(data.items[0]).toMatchObject({ action: 'something_new', actorId: null, actorName: null, targetType: null, targetId: null, targetName: null, detail: null })
    expect(data.items.slice(1, -1).map((i) => i.detail)).toEqual(odd.map(() => null))
    expect(data.items.at(-1)).toMatchObject({
      action: 'member_removed', actorId: 'gone-user', actorName: null, targetId: 'gone-member', targetName: null,
      candidateId: 'gone-candidate', candidateName: null, jobId: 'gone-job', jobTitle: null,
    })
  })
})
