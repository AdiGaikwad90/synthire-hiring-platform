import type { D1Database } from '@cloudflare/workers-types'
import type { CreateJobData } from '../../src/db/queries/jobs'
import { DEFAULT_SCORING_DIMENSIONS } from '../../src/services/scoring/dimensions'
import { signToken } from '../../src/middleware/auth'
import type { JWTPayload } from '../../src/types/auth'

/**
 * Row builders for integration tests.
 *
 * Rule (see TESTING.md): tests never hand-write INSERTs for shared entities.
 * The schema has real FKs and NOT NULL constraints, so a missing column fails
 * loudly here instead of in ten separate test files.
 */

let seq = 0
/** Deterministic within a run, unique across calls — no random flakiness. */
export const testId = (prefix: string) => `${prefix}_${++seq}`

export async function seedCompanyAndRecruiter(
  db: D1Database,
): Promise<{ companyId: string; recruiterId: string }> {
  const companyId = testId('co')
  const recruiterId = testId('usr')

  await db.prepare('INSERT INTO companies (id, name) VALUES (?, ?)')
    .bind(companyId, `Test Co ${companyId}`)
    .run()

  await db.prepare(
    `INSERT INTO users (id, company_id, email, password_hash, name, role)
     VALUES (?, ?, ?, ?, ?, 'recruiter')`,
  )
    .bind(recruiterId, companyId, `${recruiterId}@test.local`, 'x'.repeat(60), 'Test Recruiter')
    .run()

  return { companyId, recruiterId }
}

/** A company with no users. */
export async function seedCompany(db: D1Database): Promise<string> {
  const companyId = testId('co')
  await db.prepare('INSERT INTO companies (id, name) VALUES (?, ?)').bind(companyId, `Test Co ${companyId}`).run()
  return companyId
}

/**
 * A user of any role inside an existing company. `createdAt` sets who is the
 * "oldest" (SQLite format, 'YYYY-MM-DD HH:MM:SS', like the column default).
 */
export async function seedUser(
  db: D1Database,
  companyId: string,
  role: JWTPayload['role'],
  over: { status?: 'active' | 'removed'; email?: string; name?: string; passwordHash?: string; createdAt?: string } = {},
): Promise<string> {
  const userId = testId('usr')
  await db.prepare(
    `INSERT INTO users (id, company_id, email, password_hash, name, role, status, removed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`,
  )
    .bind(
      userId, companyId, over.email ?? `${userId}@test.local`, over.passwordHash ?? 'x'.repeat(60),
      over.name ?? `Test ${role}`, role, over.status ?? 'active',
      over.status === 'removed' ? new Date().toISOString() : null, over.createdAt ?? null,
    )
    .run()
  return userId
}

/**
 * Inserts a job with RAW column values, bypassing createJob(), so a test can
 * put deliberately malformed JSON into a TEXT column the way a bad migration
 * or a hand-edited row would.
 */
export async function insertRawJob(
  db: D1Database,
  companyId: string,
  recruiterId: string,
  raw: Partial<{ scoring_weights: string; required_skills: string; nice_to_have_skills: string }> = {},
): Promise<string> {
  const id = testId('job')
  await db.prepare(
    `INSERT INTO jobs (id, company_id, recruiter_id, title, scoring_weights,
                       required_skills, nice_to_have_skills)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      companyId,
      recruiterId,
      'Raw Job',
      raw.scoring_weights ?? '{"skills":40,"experience":30,"education":20,"achievements":10}',
      raw.required_skills ?? '[]',
      raw.nice_to_have_skills ?? '[]',
    )
    .run()
  return id
}

/** Queues an email row directly, for exercising the cron drain. */
export async function insertQueuedEmail(
  db: D1Database,
  over: Partial<{
    recipient_email: string
    email_type: string
    template_data: string
    scheduled_for: string
    max_retries: number
    status: string
    /** The company the email is sent for; null for one that belongs to none. */
    company_id: string | null
  }> = {},
): Promise<string> {
  const id = testId('eq')
  await db.prepare(
    `INSERT INTO email_queue
       (id, recipient_email, email_type, template_data, scheduled_for, retry_count, max_retries, status, company_id)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  )
    .bind(
      id,
      over.recipient_email ?? `${id}@test.local`,
      over.email_type ?? 'resume_uploaded',
      over.template_data ?? '{}',
      over.scheduled_for ?? new Date(Date.now() - 1000).toISOString(),
      over.max_retries ?? 3,
      over.status ?? 'pending',
      over.company_id ?? null,
    )
    .run()
  return id
}

/**
 * Complete CreateJobData with sensible defaults. Use this instead of building
 * the object inline — CreateJobData has several REQUIRED fields, and omitting
 * one produces a D1_TYPE_ERROR at runtime rather than anything readable.
 */
export function makeJobData(
  companyId: string,
  recruiterId: string,
  over: Partial<CreateJobData> = {},
): CreateJobData {
  return {
    company_id: companyId,
    recruiter_id: recruiterId,
    title: 'Test Job',
    employment_type: 'full_time',
    experience_level: 'mid',
    required_skills: [],
    nice_to_have_skills: [],
    min_years_experience: 0,
    scoring_dimensions: DEFAULT_SCORING_DIMENSIONS,
    ...over,
  }
}

// ── Auth helpers for SELF-based route tests ──────────────────────────────────

/**
 * Mints a real HS256 token with the test JWT_SECRET, so route tests exercise
 * the actual auth middleware rather than bypassing it.
 */
export async function signTestToken(
  secret: string,
  over: Partial<Omit<JWTPayload, 'iat' | 'exp'>> = {},
): Promise<string> {
  return signToken(
    {
      sub: over.sub ?? testId('usr'),
      email: over.email ?? 'test@synthire.test',
      name: over.name ?? 'Test User',
      role: over.role ?? 'recruiter',
      company_id: over.company_id ?? testId('co'),
    },
    secret,
    900,
  )
}

export const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` })

/** Minimal candidate row, already processed (the schema default, 'pending', means "not processed yet"). */
export async function insertCandidate(
  db: D1Database,
  companyId: string,
  jobId: string,
  name?: string,
): Promise<string> {
  const id = testId('cand')
  await db.prepare("INSERT INTO candidates (id, job_id, company_id, name, processing_status) VALUES (?, ?, ?, ?, 'complete')")
    .bind(id, jobId, companyId, name ?? `Candidate ${id}`)
    .run()
  return id
}

/** An interview row, without the emails and checks that `POST /api/interviews` adds. */
export async function insertInterview(
  db: D1Database,
  ids: { companyId: string; jobId: string; candidateId: string; interviewerId: string },
  overrides: { scheduled_at?: string; status?: string; interview_type_id?: string | null } = {},
): Promise<string> {
  const id = testId('int')
  await db.prepare(
    `INSERT INTO interviews (id, candidate_id, job_id, company_id, interviewer_id, scheduled_at, status, interview_type_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, ids.candidateId, ids.jobId, ids.companyId, ids.interviewerId,
    overrides.scheduled_at ?? '2030-01-01T10:00:00.000Z', overrides.status ?? 'scheduled', overrides.interview_type_id ?? null).run()
  return id
}

/** An interview round (`interview_types`) of a company. */
export async function insertInterviewType(db: D1Database, companyId: string, name: string, position = 0): Promise<string> {
  const id = testId('round')
  await db.prepare('INSERT INTO interview_types (id, company_id, name, position) VALUES (?, ?, ?, ?)').bind(id, companyId, name, position).run()
  return id
}

/** A pending team invitation. The hash is a placeholder — no link opens it. */
export async function insertInvitation(db: D1Database, companyId: string, invitedBy: string, email?: string): Promise<string> {
  const id = testId('inv')
  await db.prepare(
    `INSERT INTO invitations (id, company_id, email, role, token_hash, invited_by, created_at, expires_at)
     VALUES (?, ?, ?, 'interviewer', ?, ?, '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')`,
  ).bind(id, companyId, email ?? `${id}@example.com`, `hash-${id}`, invitedBy).run()
  return id
}

/**
 * Sets how many Neurons a company has used today — to put a test at a budget
 * limit. 0 clears it. Clear it when the test is done: every company's usage
 * also counts towards the service-wide cap that other tests run under.
 */
export async function setNeuronsUsedToday(db: D1Database, companyId: string, neurons: number): Promise<void> {
  const day = new Date().toISOString().slice(0, 10)
  await db.prepare('DELETE FROM ai_usage WHERE day = ? AND company_id = ?').bind(day, companyId).run()
  if (neurons > 0) {
    await db.prepare('INSERT INTO ai_usage (day, company_id, neurons) VALUES (?, ?, ?)').bind(day, companyId, neurons).run()
  }
}

/** One `audit_log` row (SYN-056), for a feed test that needs rows the routes would not write. */
export async function insertAuditEntry(
  db: D1Database,
  e: { companyId: string; action: string; actorId?: string; candidateId?: string; jobId?: string; fromStage?: string; toStage?: string; createdAt?: string
    targetType?: string; targetId?: string; detail?: string },
): Promise<string> {
  const id = testId('audit')
  await db.prepare(
    `INSERT INTO audit_log (id, company_id, actor_id, action, target_type, target_id, detail, candidate_id, job_id, from_stage, to_stage, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, e.companyId, e.actorId ?? null, e.action, e.targetType ?? null, e.targetId ?? null, e.detail ?? null,
    e.candidateId ?? null, e.jobId ?? null, e.fromStage ?? null, e.toStage ?? null, e.createdAt ?? new Date().toISOString()).run()
  return id
}
