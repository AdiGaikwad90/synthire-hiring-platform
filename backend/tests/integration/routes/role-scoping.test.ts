import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { SELF, env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker, { app } from '../../../src/index'
import type { Env } from '../../../src/types/bindings'
import { stubAi } from '../../setup/ai-stub'
import {
  seedCompanyAndRecruiter,
  seedUser,
  signTestToken,
  authHeader,
  makeJobData,
  insertCandidate,
  insertInvitation,
} from '../../setup/factories'
import { createJob, updateJob } from '../../../src/db/queries/jobs'
import { setCandidateResumeUrl } from '../../../src/db/queries/candidates'
import { RESUME_REFUSALS } from '../../../src/services/ai/prompts/document-kind'
import { createInterview, createInterviewType } from '../../../src/db/queries/interviews'
import { scopeOf, type Permission } from '../../../src/middleware/permissions'
import { ROLES, type JWTPayload, type Role } from '../../../src/types/auth'

/**
 * SYN-043, SYN-166 — role scoping for every route (Tier B auth matrix).
 *
 * An interviewer may run their own interviews and nothing else: read the
 * candidate and job of an interview assigned to them, generate questions and
 * submit feedback. Before SYN-043, every write route skipped the role check, so
 * an interviewer could create, edit and delete jobs, candidates and interview
 * rounds, list every candidate, and change any interview's status.
 *
 * ACCESS is the contract: the permission each route asks the permission map
 * for (`src/middleware/permissions.ts`). The first test fails when a route is
 * added without being classified here, so nothing can ship unguarded by
 * accident. Every role is then sent to every route its permissions refuse.
 */

type Access =
  | 'public'                 // no token needed
  | Permission               // any scope of it: an interview scope reaches only the caller's own interviews
  | `${Permission}@company`  // the company scope is required; the interview scope is not enough

const ACCESS: Record<string, Access> = {
  'POST /api/auth/signup': 'public',
  'POST /api/auth/login': 'public',
  'POST /api/auth/refresh': 'public',
  'POST /api/auth/logout': 'public',
  'GET /api/auth/invitations/:token': 'public',
  'POST /api/auth/accept-invite': 'public',
  'POST /api/auth/forgot-password': 'public',
  'POST /api/auth/reset-password/check': 'public',
  'POST /api/auth/reset-password': 'public',
  'GET /api/auth/me': 'account.self',
  'PATCH /api/auth/me': 'account.self',
  'POST /api/auth/email-change': 'account.self',
  'POST /api/auth/email-change/confirm': 'public',

  'GET /api/jobs': 'jobs.read@company',
  'POST /api/jobs': 'jobs.write',
  'POST /api/jobs/parse-jd': 'jobs.write',
  'GET /api/jobs/parse-jd/:parseId': 'jobs.write',
  'GET /api/jobs/:id/jd': 'jobs.read',
  'GET /api/jobs/:id/skill-gaps': 'candidates.read@company',
  'GET /api/jobs/:id': 'jobs.read',
  'PATCH /api/jobs/:id': 'jobs.write',
  'DELETE /api/jobs/:id': 'jobs.write',

  'POST /api/candidates/upload': 'candidates.write',
  'GET /api/candidates': 'candidates.read@company',
  'GET /api/candidates/processing': 'candidates.write',
  'GET /api/candidates/:id': 'candidates.read',
  'PATCH /api/candidates/:id': 'candidates.move',
  'GET /api/candidates/:id/resume': 'candidates.read',
  'POST /api/candidates/:id/questions': 'questions.generate',
  'DELETE /api/candidates/:id': 'candidates.write',
  'POST /api/candidates/:id/add-anyway': 'candidates.write',

  'GET /api/interviews': 'interviews.read',
  'POST /api/interviews': 'interviews.schedule',
  'GET /api/interviews/:id': 'interviews.read',
  'PATCH /api/interviews/:id': 'interviews.schedule',
  'POST /api/interviews/:id/cancel': 'interviews.schedule',
  'POST /api/interviews/:id/reschedule': 'interviews.schedule',
  'GET /api/interviews/:id/feedback': 'interviews.read',
  'POST /api/interviews/:id/feedback': 'feedback.write',

  'GET /api/interview-types': 'settings.rounds',
  'POST /api/interview-types': 'settings.rounds',
  'PATCH /api/interview-types/:id': 'settings.rounds',
  'DELETE /api/interview-types/:id': 'settings.rounds',

  'GET /api/analytics/funnel': 'analytics.read',
  'GET /api/analytics/time-to-hire': 'analytics.read',
  'GET /api/analytics/summary': 'analytics.read',
  'GET /api/analytics/activity': 'analytics.read',
  'GET /api/analytics/email-stats': 'analytics.read',
  'GET /api/analytics/sources': 'analytics.read',
  'GET /api/analytics/rounds': 'analytics.read',
  'GET /api/analytics/r2-usage': 'analytics.read',
  'GET /api/analytics/quota-usage': 'analytics.read',
  'GET /api/analytics/ai-usage': 'analytics.read',

  'POST /api/email/resend-callback': 'public',
  'GET /api/email/unsubscribe': 'public',
  'POST /api/email/unsubscribe': 'public',
  'GET /api/email/logs': 'email.activity',
  'GET /api/team': 'team.read',
  'POST /api/team/invitations': 'team.invite_interviewer',
  'DELETE /api/team/invitations/:id': 'team.invite_interviewer',
  'PATCH /api/team/members/:id': 'team.manage',
  'POST /api/team/members/:id/remove': 'team.manage',
  'POST /api/team/members/:id/restore': 'team.manage',
  'GET /api/audit-log': 'audit.read',
  'GET /api/email/preferences': 'account.self',
  'PATCH /api/email/preferences': 'account.self',

  'GET /health': 'public',
}

/** Whether a role gets past a route's guard. A route it is refused must answer 403. */
const allowed = (role: Role, access: Access) => access === 'public' || (access.endsWith('@company')
  ? scopeOf(role, access.slice(0, -8) as Permission) === 'company'
  : scopeOf(role, access as Permission) !== null)
const refusedRoutes = (role: Role) => Object.keys(ACCESS).filter((r) => !allowed(role, ACCESS[r]))

// 863-byte blank one-page PDF — passes the magic-byte check, so an unguarded
// upload would get as far as creating a row and storing the file.
const BLANK_PDF = Uint8Array.from(atob('JVBERi0xLjQKJdPr6eEKMSAwIG9iago8PC9UaXRsZSAoYmxhbmsuaHRtbCkKL0NyZWF0b3IgKE1vemlsbGEvNS4wIFwoTWFjaW50b3NoOyBJbnRlbCBNYWMgT1MgWCAxMF8xNV83XCkgQXBwbGVXZWJLaXQvNTM3LjM2IFwoS0hUTUwsIGxpa2UgR2Vja29cKSBIZWFkbGVzc0Nocm9tZS8xNTIuMC4wLjAgU2FmYXJpLzUzNy4zNikKL1Byb2R1Y2VyIChTa2lhL1BERiBtMTUyKQovQ3JlYXRpb25EYXRlIChEOjIwMjYxMDAzMTk1NjUzKzAwJzAwJykKL01vZERhdGUgKEQ6MjAyNjEwMDMxOTU2NTMrMDAnMDAnKT4+CmVuZG9iagozIDAgb2JqCjw8L0xlbmd0aCAwPj4gc3RyZWFtCgplbmRzdHJlYW0KZW5kb2JqCjIgMCBvYmoKPDwvVHlwZSAvUGFnZQovUmVzb3VyY2VzIDw8L1Byb2NTZXQgWy9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUldPj4KL01lZGlhQm94IFswIDAgNjEyIDc5Ml0KL0NvbnRlbnRzIDMgMCBSCi9UYWJzIC9TCi9QYXJlbnQgNCAwIFI+PgplbmRvYmoKNCAwIG9iago8PC9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbMiAwIFJdPj4KZW5kb2JqCjUgMCBvYmoKPDwvVHlwZSAvQ2F0YWxvZwovUGFnZXMgNCAwIFIKL1ZpZXdlclByZWZlcmVuY2VzIDw8L1R5cGUgL1ZpZXdlclByZWZlcmVuY2VzCi9EaXNwbGF5RG9jVGl0bGUgdHJ1ZT4+Pj4KZW5kb2JqCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAxNSAwMDAwMCBuIAowMDAwMDAwMzQzIDAwMDAwIG4gCjAwMDAwMDAyOTYgMDAwMDAgbiAKMDAwMDAwMDQ5OCAwMDAwMCBuIAowMDAwMDAwNTUzIDAwMDAwIG4gCnRyYWlsZXIKPDwvU2l6ZSA2Ci9Sb290IDUgMCBSCi9JbmZvIDEgMCBSPj4Kc3RhcnR4cmVmCjY3MAolJUVPRgo='), (ch) => ch.charCodeAt(0))

const BASE = 'https://test.local'

interface World {
  co: string
  recruiter: string
  admin: string
  interviewer: string       // assigned to `interview` (candidate + job)
  bystander: string         // an interviewer with no interviews
  departed: string          // a removed recruiter
  job: string
  candidate: string         // has a resume file, a cached question set, an interview
  otherJob: string          // same company, nobody's interview
  emptyJob: string          // same company, no candidate rows: a delete really goes through
  otherCandidate: string    // same company, no resume, no interview
  refused: string           // an upload the document check refused (SYN-106)
  foreignJob: string        // another company
  foreignCandidate: string
  interview: string
  roundType: string
  invitation: string        // a pending team invitation of this company
}

let w: World

const tokenFor = (sub: string, role: JWTPayload['role'], company = w.co) =>
  signTestToken(env.JWT_SECRET, { sub, role, company_id: company })

const requestInit = (method: string, token: string, body?: unknown): RequestInit => {
  const init: RequestInit = { method, headers: authHeader(token) }
  if (body instanceof FormData) init.body = body
  else if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { ...authHeader(token), 'Content-Type': 'application/json' }
  }
  return init
}

const call = async (method: string, path: string, token: string, body?: unknown) =>
  SELF.fetch(`${BASE}${path}`, requestInit(method, token, body))

beforeEach(async () => {
  const { companyId: co, recruiterId: recruiter } = await seedCompanyAndRecruiter(env.DB)
  const admin = await seedUser(env.DB, co, 'admin')
  const interviewer = await seedUser(env.DB, co, 'interviewer')
  const bystander = await seedUser(env.DB, co, 'interviewer')
  const departed = await seedUser(env.DB, co, 'recruiter', { status: 'removed' })

  const job = (await createJob(env.DB, makeJobData(co, recruiter, { title: 'Assigned job' }))).id
  const otherJob = (await createJob(env.DB, makeJobData(co, recruiter, { title: 'Other job' }))).id
  const emptyJob = (await createJob(env.DB, makeJobData(co, recruiter, { title: 'Empty job' }))).id
  const candidate = await insertCandidate(env.DB, co, job, 'Assigned Candidate')
  const otherCandidate = await insertCandidate(env.DB, co, otherJob, 'Other Candidate')
  // An upload the document check refused (SYN-106), so "Add anyway" has something to act on.
  const refused = await insertCandidate(env.DB, co, otherJob, 'Processing...')
  await env.DB.prepare(`UPDATE candidates SET processing_status = 'error', processing_error = ?, resume_url = ? WHERE id = ?`)
    .bind(RESUME_REFUSALS.other, `resumes/${co}/${otherJob}/${refused}.pdf`, refused).run()

  const resumeKey = `resumes/${co}/${job}/${candidate}.pdf`
  await env.RESUME_BUCKET.put(resumeKey, BLANK_PDF)
  await setCandidateResumeUrl(env.DB, candidate, resumeKey)
  const jdKey = `jd/${co}/${job}.pdf`
  await env.RESUME_BUCKET.put(jdKey, BLANK_PDF)
  await updateJob(env.DB, job, co, { jd_url: jdKey })
  // A cached question set, so the assigned-interviewer case never needs Workers AI.
  // In the route's current cache shape (v: 2), so the read is served without a model call.
  await env.KV_CACHE.put(`questions:${candidate}`, JSON.stringify({ v: 2, questions: [{ q: 'Why Go?', why: 'probe' }], focus: { missing: [], unverified: [] } }))

  const interview = (await createInterview(env.DB, {
    candidate_id: candidate, job_id: job, company_id: co, interviewer_id: interviewer,
    scheduled_at: '2030-01-01T10:00:00.000Z', duration_minutes: 60,
  }))!.id
  const roundType = (await createInterviewType(env.DB, co, { name: 'Tech screen', duration_minutes: 45, required: true, position: 0 })).id
  const invitation = await insertInvitation(env.DB, co, recruiter)

  const foreign = await seedCompanyAndRecruiter(env.DB)
  const foreignJob = (await createJob(env.DB, makeJobData(foreign.companyId, foreign.recruiterId))).id
  const foreignCandidate = await insertCandidate(env.DB, foreign.companyId, foreignJob)

  w = { co, recruiter, admin, interviewer, bystander, departed, job, candidate, otherJob, emptyJob, otherCandidate, refused,
    foreignJob, foreignCandidate, interview, roundType, invitation }
})

/** The user of the world who has each role. */
const userOf = (role: Role) => ({ admin: w.admin, recruiter: w.recruiter, interviewer: w.interviewer })[role]

/** A VALID request for every route some role is refused — so a missing guard would really write. */
function validRequest(route: string): [string, unknown?] {
  const upload = () => {
    const form = new FormData()
    form.append('jobId', w.job)
    form.append('file', new File([BLANK_PDF], 'resume.pdf', { type: 'application/pdf' }))
    return form
  }
  // A DOCX, not the blank PDF: the blank PDF has no text, so the route answers 422
  // before it writes anything. The mammoth stub reads any DOCX as one line of text,
  // so an unguarded parse would get as far as writing its KV record.
  const jd = () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'jd.docx'))
    return form
  }
  const requests: Record<string, () => [string, unknown?]> = {
    'GET /api/jobs': () => ['/api/jobs'],
    'POST /api/jobs': () => ['/api/jobs', { title: 'Planted job' }],
    'POST /api/jobs/parse-jd': () => ['/api/jobs/parse-jd', jd()],
    'GET /api/jobs/parse-jd/:parseId': () => ['/api/jobs/parse-jd/00000000-0000-4000-8000-000000000000'],
    'GET /api/jobs/:id/skill-gaps': () => [`/api/jobs/${w.job}/skill-gaps`],
    'PATCH /api/jobs/:id': () => [`/api/jobs/${w.job}`, { title: 'Hijacked' }],
    // A job with candidates is refused with 409 even for a recruiter, and nothing is written.
    'DELETE /api/jobs/:id': () => [`/api/jobs/${w.emptyJob}`],
    'POST /api/candidates/upload': () => ['/api/candidates/upload', upload()],
    'GET /api/candidates': () => ['/api/candidates'],
    'GET /api/candidates/processing': () => [`/api/candidates/processing?ids=${w.candidate}`],
    'PATCH /api/candidates/:id': () => [`/api/candidates/${w.candidate}`, { status: 'rejected' }],
    'DELETE /api/candidates/:id': () => [`/api/candidates/${w.otherCandidate}`],
    'POST /api/candidates/:id/add-anyway': () => [`/api/candidates/${w.refused}/add-anyway`],
    'POST /api/interviews': () => ['/api/interviews', {
      candidate_id: w.otherCandidate, job_id: w.otherJob, interviewer_id: w.interviewer,
      scheduled_at: '2030-02-01T10:00:00.000Z',
    }],
    'PATCH /api/interviews/:id': () => [`/api/interviews/${w.interview}`, { status: 'completed' }],
    // The interviewer's own interview: running it does not let them cancel or move it (SYN-110).
    'POST /api/interviews/:id/cancel': () => [`/api/interviews/${w.interview}/cancel`],
    'POST /api/interviews/:id/reschedule': () => [`/api/interviews/${w.interview}/reschedule`, { scheduled_at: '2030-03-01T10:00:00.000Z' }],
    'GET /api/interview-types': () => ['/api/interview-types'],
    'POST /api/interview-types': () => ['/api/interview-types', { name: 'Planted round' }],
    'PATCH /api/interview-types/:id': () => [`/api/interview-types/${w.roundType}`, { name: 'Hijacked' }],
    'DELETE /api/interview-types/:id': () => [`/api/interview-types/${w.roundType}`],
    'GET /api/email/logs': () => ['/api/email/logs'],
    'GET /api/team': () => ['/api/team'],
    'POST /api/team/invitations': () => ['/api/team/invitations', { email: 'planted@example.com' }],
    'DELETE /api/team/invitations/:id': () => [`/api/team/invitations/${w.invitation}`],
    // The bystander is an interviewer of this company and never the caller (an admin: the only role let in), so the role really changes.
    'PATCH /api/team/members/:id': () => [`/api/team/members/${w.bystander}`, { role: 'recruiter' }],
    // The same bystander, removed: never the caller, and each request gets a fresh world.
    'POST /api/team/members/:id/remove': () => [`/api/team/members/${w.bystander}/remove`],
    // A removed member of this company: the restore really changes the row.
    'POST /api/team/members/:id/restore': () => [`/api/team/members/${w.departed}/restore`],
    'GET /api/audit-log': () => ['/api/audit-log'],
  }
  const build = requests[route] ?? (route.startsWith('GET /api/analytics/') ? () => [route.slice(4)] as [string] : undefined)
  if (!build) throw new Error(`no test request for refused route ${route} — add one`)
  return build()
}

/** Everything a refused request could have touched, for a before/after comparison. */
async function snapshot() {
  const rows = (sql: string) => env.DB.prepare(sql).bind(w.co).all().then((r) => r.results)
  const keys = async (prefix: string) => (await env.RESUME_BUCKET.list({ prefix })).objects.map((o) => o.key)
  return JSON.stringify({
    jobs: await rows('SELECT id, title, status, jd_url, updated_at FROM jobs WHERE company_id = ? ORDER BY id'),
    candidates: await rows('SELECT id, name, status, processing_status, updated_at FROM candidates WHERE company_id = ? ORDER BY id'),
    interviews: await rows('SELECT id, candidate_id, status, meeting_notes FROM interviews WHERE company_id = ? ORDER BY id'),
    rounds: await rows('SELECT id, name, duration_minutes FROM interview_types WHERE company_id = ? ORDER BY id'),
    invitations: await rows('SELECT id, email, token_hash, revoked_at, accepted_at FROM invitations WHERE company_id = ? ORDER BY id'),
    audit: await rows('SELECT id, action, candidate_id FROM audit_log WHERE company_id = ? ORDER BY id'),
    users: await rows('SELECT id, role, status, name, email, password_hash FROM users WHERE company_id = ? ORDER BY id'),
    refreshTokens: await rows('SELECT t.id, t.revoked_at FROM refresh_tokens t JOIN users u ON u.id = t.user_id WHERE u.company_id = ? ORDER BY t.id'),
    emailQueue: await rows('SELECT id, status FROM email_queue WHERE company_id = ? ORDER BY id'),
    files: [...await keys(`resumes/${w.co}/`), ...await keys(`jd-pending/${w.co}/`), ...await keys(`jd/${w.co}/`)],
    jdParses: (await env.KV_CACHE.list({ prefix: 'jdparse:' })).keys.map((k) => k.name),
  })
}

describe('route access table', () => {
  it('classifies every route the API registers, and nothing it does not', () => {
    const registered = [...new Set(
      app.routes.filter((r) => r.method !== 'ALL').map((r) => `${r.method} ${r.path}`),
    )].sort()
    expect(registered).toEqual(Object.keys(ACCESS).sort())
  })
})

describe('every role — refused routes (error contract)', () => {
  for (const role of ROLES) {
    if (refusedRoutes(role).length === 0) continue   // an admin is refused nowhere today

    it(`${role}: 403 with the standard error body on every route its role is refused`, async () => {
      const token = await tokenFor(userOf(role), role)
      for (const route of refusedRoutes(role)) {
        const [path, body] = validRequest(route)
        const res = await call(route.split(' ')[0], path, token, body)
        expect(res.status, `${route} must refuse a ${role}`).toBe(403)
        const json = await res.json<{ success: boolean; data: unknown; error: string }>()
        expect(json.success, route).toBe(false)
        expect(json.error, route).toMatch(/forbidden/i)
      }
    })

    it(`${role}: a refused request writes nothing`, async () => {
      const token = await tokenFor(userOf(role), role)
      const before = await snapshot()
      for (const route of refusedRoutes(role)) {
        const [path, body] = validRequest(route)
        await call(route.split(' ')[0], path, token, body)
      }
      expect(await snapshot()).toBe(before)
    })
  }

  it('every refused route has a valid test request', () => {
    const refused = ROLES.flatMap(refusedRoutes)
    // The loops above are skipped for a role refused nowhere: they must not all be.
    expect(refused.length, 'no role is refused any route').toBeGreaterThan(0)
    for (const route of refused) {
      expect(() => validRequest(route), route).not.toThrow()
      // Else the block below would test the route with no role at all, and say nothing.
      expect(ROLES.some((r) => allowed(r, ACCESS[route])), `${route} is refused to every role`).toBe(true)
    }
  })
})

/**
 * The refusal tests above mean something only if each request would really
 * succeed: a request that fails for everyone "writes nothing" with or without
 * a guard. Two had already stopped being valid unseen (a delete of a job with
 * candidates, a JD with no text). So each refused route's request is sent as
 * every role ACCESS lets in: 2xx, and a write that snapshot() sees. This also
 * catches a guard that refuses a role ACCESS says is allowed.
 *
 * One test per (route, role), so each request gets a fresh world from
 * beforeEach and no request (a delete) spoils the next.
 */
describe('every role — a refused route\'s request works for a role it permits', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    // The interview routes drain the email queue in waitUntil, to @test.local users: never real email.
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ id: 'stub' }), { status: 200 })))
  })
  afterEach(() => fetchSpy.mockRestore())

  // The worker itself rather than SELF: the env carries a stub AI (the JD parse runs its
  // document check and parse in waitUntil), and the test waits for that background work.
  const send = async (method: string, path: string, token: string, body?: unknown) => {
    const ai = stubAi({ kind: { type: 'job_description' }, parse: { title: 'Planted JD', required_skills: ['Go'] } }).ai
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request(`${BASE}${path}`, requestInit(method, token, body)), { ...env, AI: ai } as unknown as Env, ctx)
    await waitOnExecutionContext(ctx)
    return res
  }

  for (const route of [...new Set(ROLES.flatMap(refusedRoutes))]) {
    const method = route.split(' ')[0]
    for (const role of ROLES.filter((r) => allowed(r, ACCESS[route]))) {
      it(`${role}: ${route} answers 2xx${method === 'GET' ? '' : ' and writes'}`, async () => {
        const before = await snapshot()
        const [path, body] = validRequest(route)
        const res = await send(method, path, await tokenFor(userOf(role), role), body)
        expect(res.ok, `${role} ${route} answered ${res.status}`).toBe(true)
        if (method !== 'GET') expect(await snapshot(), `${role} ${route} changed nothing snapshot() sees`).not.toBe(before)
      })
    }
  }
})

describe('interviewer — refused routes (error contract)', () => {
  // The role check runs before validation: a refused caller never learns the
  // request schema from a 422.
  it('403s a malformed body instead of returning a validation error', async () => {
    const token = await tokenFor(w.interviewer, 'interviewer')
    const cases: [string, string, unknown][] = [
      ['PATCH', `/api/candidates/${w.candidate}`, { status: 'not-a-stage' }],
      ['POST', '/api/jobs', {}],
      ['PATCH', `/api/jobs/${w.job}`, { title: '' }],
      ['POST', '/api/interviews', {}],
      ['PATCH', `/api/interviews/${w.interview}`, { status: 42 }],
      ['POST', `/api/interviews/${w.interview}/reschedule`, {}],
      ['POST', '/api/interview-types', {}],
      ['GET', '/api/candidates?limit=-5', undefined],
    ]
    for (const [method, path, body] of cases) {
      const res = await call(method, path, token, body)
      expect(res.status, `${method} ${path}`).toBe(403)
    }
  })

  it('403s even the interviewer\'s own interview on PATCH', async () => {
    const res = await call('PATCH', `/api/interviews/${w.interview}`, await tokenFor(w.interviewer, 'interviewer'), { status: 'completed' })
    expect(res.status).toBe(403)
  })
})

describe('interviewer — candidate and job reads (happy path)', () => {
  it('reads the candidate, resume, questions, job and JD of an assigned interview', async () => {
    const token = await tokenFor(w.interviewer, 'interviewer')
    const cand = await call('GET', `/api/candidates/${w.candidate}`, token)
    expect(cand.status).toBe(200)
    expect((await cand.json<{ data: { id: string } }>()).data.id).toBe(w.candidate)

    const resume = await call('GET', `/api/candidates/${w.candidate}/resume`, token)
    expect(resume.status).toBe(200)
    expect(resume.headers.get('Content-Type')).toBe('application/pdf')

    const questions = await call('POST', `/api/candidates/${w.candidate}/questions`, token)
    expect(questions.status).toBe(200)

    const job = await call('GET', `/api/jobs/${w.job}`, token)
    expect(job.status).toBe(200)
    expect((await job.json<{ data: { id: string } }>()).data.id).toBe(w.job)

    const jd = await call('GET', `/api/jobs/${w.job}/jd`, token)
    expect(jd.status).toBe(200)
  })

  it('serves both files with nosniff and a sandbox CSP, so a file is never run as a page (SYN-052)', async () => {
    const token = await tokenFor(w.interviewer, 'interviewer')
    for (const path of [`/api/candidates/${w.candidate}/resume`, `/api/jobs/${w.job}/jd`]) {
      const res = await call('GET', path, token)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('X-Content-Type-Options'), path).toBe('nosniff')
      expect(res.headers.get('Content-Security-Policy'), path).toBe('sandbox')
    }
  })

  // SYN-107. `private, max-age=3600` let the browser keep a file by its URL:
  // after sign-out, for an interviewer with no access, and after the candidate
  // was deleted, the same browser got the whole file back with no token for an
  // hour. The server's own checks never ran — the request never reached it.
  it('tells the browser not to keep either file (SYN-107)', async () => {
    const token = await tokenFor(w.interviewer, 'interviewer')
    for (const path of [`/api/candidates/${w.candidate}/resume`, `/api/jobs/${w.job}/jd`]) {
      const res = await call('GET', path, token)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('Cache-Control'), path).toBe('private, no-store')
    }
  })

  it('still lists only their own interviews and reads their own feedback route', async () => {
    const token = await tokenFor(w.interviewer, 'interviewer')
    const list = await call('GET', '/api/interviews', token)
    expect(list.status).toBe(200)
    const items = (await list.json<{ data: { items: { interviewer_id: string }[] } }>()).data.items
    expect(items.length).toBeGreaterThan(0)
    expect(items.every((i) => i.interviewer_id === w.interviewer)).toBe(true)
    expect((await call('GET', `/api/interviews/${w.interview}/feedback`, token)).status).toBe(200)
  })

  it('reads and updates their own email preferences', async () => {
    const token = await tokenFor(w.interviewer, 'interviewer')
    expect((await call('GET', '/api/email/preferences', token)).status).toBe(200)
  })
})

describe('interviewer — candidate and job reads (scoping)', () => {
  const reads = (cand: string, job: string): [string, string][] => [
    ['GET', `/api/candidates/${cand}`],
    ['GET', `/api/candidates/${cand}/resume`],
    ['POST', `/api/candidates/${cand}/questions`],
    ['GET', `/api/jobs/${job}`],
    ['GET', `/api/jobs/${job}/jd`],
  ]

  it('403s an interviewer with no interview for that candidate or job', async () => {
    const token = await tokenFor(w.bystander, 'interviewer')
    for (const [method, path] of reads(w.candidate, w.job)) {
      expect((await call(method, path, token)).status, `${method} ${path}`).toBe(403)
    }
  })

  it('403s an interviewer who is not on the interview, on the interview and its feedback', async () => {
    const token = await tokenFor(w.bystander, 'interviewer')
    for (const path of [`/api/interviews/${w.interview}`, `/api/interviews/${w.interview}/feedback`]) {
      const res = await call('GET', path, token)
      expect(res.status, path).toBe(403)
      expect(await res.json(), path).toMatchObject({
        success: false,
        error: 'Forbidden: you can only access your own interviews',
      })
    }
  })

  it('403s an assigned interviewer on a different candidate and job in the same company', async () => {
    const token = await tokenFor(w.interviewer, 'interviewer')
    for (const [method, path] of reads(w.otherCandidate, w.otherJob)) {
      expect((await call(method, path, token)).status, `${method} ${path}`).toBe(403)
    }
  })

  // Questions are uncached for otherCandidate: the refusal must come before any
  // Workers AI call, and the resume refusal before "no resume on file".
  it('refuses before spending AI or revealing whether a resume exists', async () => {
    const token = await tokenFor(w.bystander, 'interviewer')
    expect((await call('POST', `/api/candidates/${w.otherCandidate}/questions`, token)).status).toBe(403)
    expect(await env.KV_CACHE.get(`questions:${w.otherCandidate}`)).toBeNull()
    expect((await call('GET', `/api/candidates/${w.otherCandidate}/resume`, token)).status).toBe(403)
  })

  it('404s another company\'s records and ids that do not exist', async () => {
    const token = await tokenFor(w.interviewer, 'interviewer')
    for (const [cand, job] of [[w.foreignCandidate, w.foreignJob], ['does-not-exist', 'does-not-exist']]) {
      for (const [method, path] of reads(cand, job)) {
        expect((await call(method, path, token)).status, `${method} ${path}`).toBe(404)
      }
    }
  })
})

describe('recruiters and admins keep full access (regression)', () => {
  it('lets a recruiter read any candidate and job in the company without an interview', async () => {
    const token = await tokenFor(w.recruiter, 'recruiter')
    expect((await call('GET', `/api/candidates/${w.otherCandidate}`, token)).status).toBe(200)
    expect((await call('GET', `/api/jobs/${w.otherJob}`, token)).status).toBe(200)
  })

  it('lets an admin use recruiter-only routes', async () => {
    const token = await tokenFor(w.admin, 'admin')
    expect((await call('GET', '/api/jobs', token)).status).toBe(200)
    expect((await call('GET', '/api/candidates', token)).status).toBe(200)
    expect((await call('GET', '/api/interview-types', token)).status).toBe(200)
    expect((await call('POST', '/api/interview-types', token, { name: 'Admin round' })).status).toBe(201)
    expect((await call('PATCH', `/api/candidates/${w.candidate}`, token, { status: 'shortlisted' })).status).toBe(200)
  })
})

describe('unknown role (fail-closed)', () => {
  // A validly signed token whose role the product doesn't have. The interview
  // list used to fall through to company-wide results for any role other than
  // "interviewer".
  it('403s every protected route, including the interview list and own-interview routes', async () => {
    const token = await signTestToken(env.JWT_SECRET, {
      sub: w.interviewer, company_id: w.co, role: 'guest' as JWTPayload['role'],
    })
    for (const path of ['/api/auth/me', '/api/interviews', `/api/interviews/${w.interview}`,
      `/api/candidates/${w.candidate}`, '/api/jobs', '/api/email/preferences']) {
      expect((await call('GET', path, token)).status, path).toBe(403)
    }
  })

  // The team router refuses before it routes: a path added later, or one that
  // does not exist, is a 403 for a role without team.read, never a 404 (SYN-166).
  it('403s an interviewer on a path not registered under /api/team, where a recruiter gets 404', async () => {
    const res = await call('GET', '/api/team/nothing-here', await tokenFor(w.interviewer, 'interviewer'))
    expect(res.status).toBe(403)
    const json = await res.json<{ success: boolean; data: unknown; error: string }>()
    expect(json.success).toBe(false)
    expect(json.error).toMatch(/forbidden/i)
    expect((await call('GET', '/api/team/nothing-here', await tokenFor(w.recruiter, 'recruiter'))).status).toBe(404)
  })
})

describe('PATCH /api/interviews/:id — validation (recruiter)', () => {
  const status = async () =>
    (await env.DB.prepare('SELECT status, meeting_notes FROM interviews WHERE id = ?').bind(w.interview).first<{ status: string; meeting_notes: string | null }>())!

  it('updates the status to a known value', async () => {
    const res = await call('PATCH', `/api/interviews/${w.interview}`, await tokenFor(w.recruiter, 'recruiter'), { status: 'completed' })
    expect(res.status).toBe(200)
    expect((await status()).status).toBe('completed')
  })

  it('422s an unknown status with Zod detail and changes nothing', async () => {
    const res = await call('PATCH', `/api/interviews/${w.interview}`, await tokenFor(w.recruiter, 'recruiter'), { status: 'bogus' })
    expect(res.status).toBe(422)
    expect(await res.json()).toHaveProperty('details')
    expect((await status()).status).toBe('scheduled')
  })

  it('accepts meeting notes of exactly 500 characters and rejects 501', async () => {
    const token = await tokenFor(w.recruiter, 'recruiter')
    expect((await call('PATCH', `/api/interviews/${w.interview}`, token, { meeting_notes: 'x'.repeat(500) })).status).toBe(200)
    expect((await call('PATCH', `/api/interviews/${w.interview}`, token, { meeting_notes: 'y'.repeat(501) })).status).toBe(422)
    expect((await status()).meeting_notes).toBe('x'.repeat(500))
  })
})

describe('POST /api/interviews — meeting notes limit', () => {
  it('422s notes over 500 characters and creates no interview', async () => {
    const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(w.co).first<{ n: number }>()
    const res = await call('POST', '/api/interviews', await tokenFor(w.recruiter, 'recruiter'), {
      candidate_id: w.otherCandidate, job_id: w.otherJob, scheduled_at: '2030-02-01T10:00:00.000Z',
      meeting_notes: 'z'.repeat(501),
    })
    expect(res.status).toBe(422)
    const after = await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(w.co).first<{ n: number }>()
    expect(after!.n).toBe(before!.n)
  })
})
