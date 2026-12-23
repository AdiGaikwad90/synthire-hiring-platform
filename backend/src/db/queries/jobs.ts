import { nanoid } from 'nanoid'
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import type { JobRow } from '../../types/db'
import { AppError } from '../../types/api'
import { NOT_A_FAILED_UPLOAD, containsText } from './candidates'
import { runWithAudit, type When } from './audit'
import {
  normalizeScoringDimensions,
  DEFAULT_SCORING_DIMENSIONS,
  type ScoringDimensions,
} from '../../services/scoring/dimensions'

// ── Deserialization helpers ───────────────────────────────────────────────────

type ParsedJobRow = Omit<JobRow, 'scoring_weights' | 'required_skills' | 'nice_to_have_skills'> & {
  scoring_dimensions: ScoringDimensions
  required_skills: string[]
  nice_to_have_skills: string[]
}

export function toJob(row: JobRow): ParsedJobRow {
  let scoring_dimensions = DEFAULT_SCORING_DIMENSIONS
  try {
    scoring_dimensions = normalizeScoringDimensions(JSON.parse(row.scoring_weights))
  } catch {
    // fall through to default
  }

  let required_skills: string[] = []
  try {
    const parsed = JSON.parse(row.required_skills)
    if (Array.isArray(parsed)) required_skills = parsed
  } catch {}

  let nice_to_have_skills: string[] = []
  try {
    const parsed = JSON.parse(row.nice_to_have_skills)
    if (Array.isArray(parsed)) nice_to_have_skills = parsed
  } catch {}

  // Strip the legacy `scoring_weights` JSON string from the response; expose
  // only the parsed `scoring_dimensions` field.
  const { scoring_weights: _legacy, ...rest } = row
  void _legacy
  return { ...rest, scoring_dimensions, required_skills, nice_to_have_skills }
}

// ── List jobs ─────────────────────────────────────────────────────────────────

export async function listJobs(
  db: D1Database,
  companyId: string,
  opts: { status?: string; search?: string; page: number; limit: number }
): Promise<{ items: ReturnType<typeof toJob>[]; total: number }> {
  const { status, page, limit } = opts
  const search = opts.search?.trim().slice(0, 500)
  const offset = (page - 1) * limit

  const conditions: string[] = ['j.company_id = ?']
  const params: unknown[] = [companyId]

  if (status) {
    conditions.push('j.status = ?')
    params.push(status)
  }

  if (search) {
    conditions.push(`(${containsText('j.title')} OR ${containsText('j.department')} OR ${containsText('j.location')})`)
    params.push(search, search, search)
  }

  const where = conditions.join(' AND ')

  const countResult = await db
    .prepare(`SELECT COUNT(*) as total FROM jobs j WHERE ${where}`)
    .bind(...params)
    .first<{ total: number }>()

  const total = countResult?.total ?? 0

  // `j.id` last: jobs created at the same moment must keep one order, or two
  // pages of the list could repeat a job or skip one (SYN-070).
  const rows = await db
    .prepare(
      `SELECT j.*, COUNT(c.id) as candidate_count
       FROM jobs j
       LEFT JOIN candidates c ON c.job_id = j.id AND c.company_id = j.company_id AND c.${NOT_A_FAILED_UPLOAD}
       WHERE ${where}
       GROUP BY j.id
       ORDER BY j.created_at DESC, j.id LIMIT ? OFFSET ?`
    )
    .bind(...params, limit, offset)
    .all<JobRow & { candidate_count: number }>()

  const items = (rows.results ?? []).map(r => ({ ...toJob(r), candidate_count: r.candidate_count ?? 0 }))

  return { items, total }
}

// ── Create job ────────────────────────────────────────────────────────────────

export type CreateJobData = {
  company_id: string
  recruiter_id: string
  title: string
  description?: string
  department?: string
  location?: string
  employment_type: string
  experience_level: string
  salary_range?: string
  required_skills: string[]
  nice_to_have_skills: string[]
  min_years_experience: number
  education_requirement?: string | null
  scoring_dimensions: ScoringDimensions
  status?: string
  jd_url?: string | null
}

/** With `audit`, the row it builds for the new job's id goes in the insert's batch (SYN-172). */
export async function createJob(
  db: D1Database,
  data: CreateJobData,
  audit?: (jobId: string) => D1PreparedStatement,
): Promise<ReturnType<typeof toJob>> {
  const id = nanoid()
  const now = new Date().toISOString()

  const insert = db
    .prepare(
      `INSERT INTO jobs (
        id, company_id, recruiter_id, title, description, department, location,
        employment_type, experience_level, salary_range, status,
        scoring_weights, required_skills, nice_to_have_skills,
        min_years_experience, education_requirement, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      data.company_id,
      data.recruiter_id,
      data.title,
      data.description ?? null,
      data.department ?? null,
      data.location ?? null,
      data.employment_type,
      data.experience_level,
      data.salary_range ?? null,
      JSON.stringify(data.scoring_dimensions),
      JSON.stringify(data.required_skills),
      JSON.stringify(data.nice_to_have_skills),
      data.min_years_experience,
      data.education_requirement ?? null,
      now,
      now
    )
  await runWithAudit(db, insert, audit?.(id))

  const row = await db
    .prepare('SELECT * FROM jobs WHERE id = ?')
    .bind(id)
    .first<JobRow>()

  if (!row) throw new AppError('Failed to retrieve created job', 500)
  return toJob(row)
}

// ── Get job ───────────────────────────────────────────────────────────────────

export async function getJob(
  db: D1Database,
  id: string,
  companyId: string
): Promise<ReturnType<typeof toJob> | null> {
  const row = await db
    .prepare('SELECT * FROM jobs WHERE id = ? AND company_id = ? LIMIT 1')
    .bind(id, companyId)
    .first<JobRow>()

  return row ? toJob(row) : null
}

/** A job's candidates as the job list counts them: same company, failed uploads left out (SYN-069). */
export async function countJobCandidates(db: D1Database, jobId: string, companyId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM candidates c WHERE c.job_id = ? AND c.company_id = ? AND c.${NOT_A_FAILED_UPLOAD}`)
    .bind(jobId, companyId)
    .first<{ n: number }>()
  return row?.n ?? 0
}

// ── Update job ────────────────────────────────────────────────────────────────

/**
 * With `audit`, its row is built on the UPDATE's own condition — the job is
 * still there — and goes in the UPDATE's batch (SYN-172). No field, no UPDATE, no row.
 */
export async function updateJob(
  db: D1Database,
  id: string,
  companyId: string,
  data: Partial<CreateJobData>,
  audit?: (when: When) => D1PreparedStatement,
): Promise<ReturnType<typeof toJob> | null> {
  const setClauses: string[] = []
  const params: unknown[] = []

  if (data.title !== undefined) { setClauses.push('title = ?'); params.push(data.title) }
  if (data.description !== undefined) { setClauses.push('description = ?'); params.push(data.description) }
  if (data.department !== undefined) { setClauses.push('department = ?'); params.push(data.department) }
  if (data.location !== undefined) { setClauses.push('location = ?'); params.push(data.location) }
  if (data.employment_type !== undefined) { setClauses.push('employment_type = ?'); params.push(data.employment_type) }
  if (data.experience_level !== undefined) { setClauses.push('experience_level = ?'); params.push(data.experience_level) }
  if (data.salary_range !== undefined) { setClauses.push('salary_range = ?'); params.push(data.salary_range) }
  if (data.required_skills !== undefined) { setClauses.push('required_skills = ?'); params.push(JSON.stringify(data.required_skills)) }
  if (data.nice_to_have_skills !== undefined) { setClauses.push('nice_to_have_skills = ?'); params.push(JSON.stringify(data.nice_to_have_skills)) }
  if (data.min_years_experience !== undefined) { setClauses.push('min_years_experience = ?'); params.push(data.min_years_experience) }
  if (data.education_requirement !== undefined) { setClauses.push('education_requirement = ?'); params.push(data.education_requirement) }
  if (data.scoring_dimensions !== undefined) { setClauses.push('scoring_weights = ?'); params.push(JSON.stringify(data.scoring_dimensions)) }
  if (data.status !== undefined) { setClauses.push('status = ?'); params.push(data.status) }
  if (data.jd_url !== undefined) { setClauses.push('jd_url = ?'); params.push(data.jd_url) }

  if (setClauses.length === 0) {
    return getJob(db, id, companyId)
  }

  setClauses.push('updated_at = ?')
  params.push(new Date().toISOString())

  params.push(id, companyId)

  await runWithAudit(
    db,
    db.prepare(`UPDATE jobs SET ${setClauses.join(', ')} WHERE id = ? AND company_id = ?`).bind(...params),
    audit?.({ sql: 'EXISTS (SELECT 1 FROM jobs WHERE id = ? AND company_id = ?)', binds: [id, companyId] }),
  )

  return getJob(db, id, companyId)
}

// ── Delete job  ──────────────────────────────────────────────────

export type DeleteJobResult =
  | { deleted: true; jdUrl: string | null }
  | { deleted: false; reason: 'not_found' }
  | { deleted: false; reason: 'has_candidates'; candidates: number; failedUploads: number }

/**
 * Deletes a job that has no candidates. Any row counts — scored, still in
 * processing, or a failed upload: the schema would cascade to all of them and
 * leave their files and embeddings behind. The delete itself re-checks, so a
 * resume uploaded between the count and the delete is not swept away (SYN-017).
 * A refusal counts failed uploads apart: no list calls them candidates, so one
 * number for both did not match the job's tab (SYN-122).
 * With `audit`, its row is built on the DELETE's own condition and goes in the
 * DELETE's batch (SYN-172); it gets the title the count read.
 */
export async function deleteJob(
  db: D1Database,
  id: string,
  companyId: string,
  audit?: (when: When, title: string) => D1PreparedStatement,
): Promise<DeleteJobResult> {
  const count = () =>
    db
      .prepare(
        `SELECT j.jd_url, j.title,
                (SELECT COUNT(*) FROM candidates c WHERE c.job_id = j.id AND c.${NOT_A_FAILED_UPLOAD}) AS candidates,
                (SELECT COUNT(*) FROM candidates c WHERE c.job_id = j.id AND NOT (c.${NOT_A_FAILED_UPLOAD})) AS failed_uploads
           FROM jobs j WHERE j.id = ? AND j.company_id = ? LIMIT 1`,
      )
      .bind(id, companyId)
      .first<{ jd_url: string | null; title: string; candidates: number; failed_uploads: number }>()
  const refused = (j: { candidates: number; failed_uploads: number }): DeleteJobResult =>
    ({ deleted: false, reason: 'has_candidates', candidates: j.candidates, failedUploads: j.failed_uploads })

  const job = await count()
  if (!job) return { deleted: false, reason: 'not_found' }
  if (job.candidates + job.failed_uploads > 0) return refused(job)

  const deletable = 'id = ? AND company_id = ? AND NOT EXISTS (SELECT 1 FROM candidates c WHERE c.job_id = jobs.id)'
  const result = await runWithAudit(
    db,
    db.prepare(`DELETE FROM jobs WHERE ${deletable}`).bind(id, companyId),
    audit?.({ sql: `EXISTS (SELECT 1 FROM jobs WHERE ${deletable})`, binds: [id, companyId] }, job.title),
  )
  if ((result.meta?.changes ?? 0) > 0) return { deleted: true, jdUrl: job.jd_url }

  // Lost a race: a candidate arrived, or someone else deleted the job.
  const now = await count()
  return now ? refused(now) : { deleted: false, reason: 'not_found' }
}
