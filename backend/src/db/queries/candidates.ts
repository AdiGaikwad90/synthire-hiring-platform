import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { nanoid } from 'nanoid'
import type { CandidateRow } from '../../types/db'
import { AppError, CANDIDATE_STAGES } from '../../types/api'
import { auditCandidate } from './audit'
import type { ParsedResume } from '../../services/ai/prompts/parse-resume'
import { RESUME_REFUSALS, isResumeRefusal } from '../../services/ai/prompts/document-kind'
import type { ScoringResult } from '../../services/scoring/pipeline'
import type { ScoreAttribution } from '../../services/scoring/attribution'
import { yearsOfExperience, highestDegree, type DegreeLevel } from '../../utils/resume-facts'

// ── Deserialization helper ────────────────────────────────────────────────────

export function toCandidate(row: CandidateRow) {
  let technical_skills: string[] = []
  let professional_experience: ParsedResume['professional_experience'] = []
  let education_details: ParsedResume['education_details'] = []
  let certifications: string[] = []
  let achievements: string[] = []
  let ai_analysis: string | null = null
  let parsed_resume: ParsedResume | null = null
  let score_attribution: ScoreAttribution | null = null

  try { technical_skills = JSON.parse(row.technical_skills) } catch { technical_skills = [] }
  try { professional_experience = JSON.parse(row.professional_experience) } catch { professional_experience = [] }
  try { education_details = JSON.parse(row.education_details) } catch { education_details = [] }
  try { certifications = JSON.parse(row.certifications) } catch { certifications = [] }
  try { achievements = JSON.parse(row.achievements) } catch { achievements = [] }
  ai_analysis = row.ai_analysis ?? null
  try { parsed_resume = row.parsed_resume ? JSON.parse(row.parsed_resume) : null } catch { parsed_resume = null }
  try { score_attribution = row.score_attribution ? JSON.parse(row.score_attribution) : null } catch { score_attribution = null }

  // The hash of the file is for the duplicate check alone: no answer of the API has it (SYN-117).
  const { file_hash: _hash, ...rest } = row
  void _hash
  return {
    ...rest,
    technical_skills,
    professional_experience,
    education_details,
    certifications,
    achievements,
    ai_analysis,
    parsed_resume,
    score_attribution,
  }
}

// ── Create candidate ──────────────────────────────────────────────────────────

/**
 * How many rows a company (bound `?`) created on the current UTC day.
 * `created_at >= date('now')`, not `date(created_at) = …`: it holds for both
 * stored formats (`2026-11-29T10:00:00.000Z` and `2026-11-29 10:00:00` are
 * both text after `2026-11-29`) and it can use the (company_id, created_at) index.
 */
const UPLOADS_TODAY = "SELECT COUNT(*) AS n FROM candidates WHERE company_id = ? AND created_at >= date('now')"

export async function createCandidate(
  db: D1Database,
  data: {
    job_id: string
    company_id: string
    name: string
    email?: string
    phone?: string
    location?: string
    resume_url?: string
    processing_status: string
    source?: string | null
    /** The name the uploaded file had, cleaned by `uploadedFileName()` (SYN-116). */
    file_name?: string | null
    /** SHA-256 of the file's bytes, `sha256Hex()` (SYN-117). */
    file_hash?: string | null
  },
  /**
   * With `maxToday`: create the row only while the company has fewer uploads
   * than that on the current UTC day, else return null. The count and the
   * insert are one statement, so files dropped together — the upload dialog
   * sends a whole batch at once — cannot all pass a check that each read
   * before any of them wrote (SYN-046).
   *
   * With `file_hash`: create the row only while the job does not have the file
   * (`SAME_FILE_ON_JOB`), else throw 409 — in the same statement, for the same
   * reason (SYN-117). A file that is both a copy and over the limit is a copy.
   */
  opts: { maxToday?: number } = {},
): Promise<ReturnType<typeof toCandidate> | null> {
  const id = nanoid()
  const now = new Date().toISOString()
  const limited = opts.maxToday !== undefined
  const hash = data.file_hash || null
  const sameFile = hash ? [data.company_id, data.job_id, hash] : []
  const conditions = [...(limited ? [`(${UPLOADS_TODAY}) < ?`] : []), ...(hash ? [`NOT EXISTS (${SAME_FILE_ON_JOB})`] : [])]

  const insert = db
    .prepare(
      `INSERT INTO candidates (
        id, job_id, company_id, name, email, phone, location, resume_url,
        parsed_resume, technical_skills, professional_experience, education_details,
        certifications, achievements, overall_score, semantic_score, skills_score,
        experience_score, education_score, achievements_score, ai_analysis,
        status, parsing_quality, model_used, processing_status, processing_error,
        created_at, updated_at, source, file_name, file_hash
      ) SELECT
        ?, ?, ?, ?, ?, ?, ?, ?,
        NULL, '[]', '[]', '[]',
        '[]', '[]', NULL, NULL, NULL,
        NULL, NULL, NULL, NULL,
        'new', NULL, NULL, ?, NULL,
        ?, ?, ?, ?, ?
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}`
    )
    .bind(
      id,
      data.job_id,
      data.company_id,
      data.name,
      data.email ?? null,
      data.phone ?? null,
      data.location ?? null,
      data.resume_url ?? null,
      data.processing_status,
      now,
      now,
      data.source ?? null,
      data.file_name ?? null,
      hash,
      ...(limited ? [data.company_id, opts.maxToday] : []),
      ...sameFile,
    )

  // One transaction: the reason for a refusal is read from the state that refused the row.
  const [inserted, same] = await db.batch([insert, ...(hash ? [db.prepare(SAME_FILE_ON_JOB).bind(...sameFile)] : [])])
  if ((inserted.meta?.changes ?? 0) === 0) {
    if (same?.results.length) throw new AppError(DUPLICATE_FILE_MESSAGE, 409)
    return null
  }

  const row = await db
    .prepare('SELECT * FROM candidates WHERE id = ? LIMIT 1')
    .bind(id)
    .first<CandidateRow>()

  if (!row) throw new Error('Failed to retrieve created candidate')
  return toCandidate(row)
}

// ── Update candidate after parsing ───────────────────────────────────────────

export async function updateCandidateParsed(
  db: D1Database,
  id: string,
  parsed: ParsedResume,
  resumeUrl: string
): Promise<void> {
  const now = new Date().toISOString()

  await db
    .prepare(
      `UPDATE candidates SET
        name = ?,
        email = ?,
        phone = ?,
        location = ?,
        resume_url = ?,
        technical_skills = ?,
        professional_experience = ?,
        education_details = ?,
        certifications = ?,
        achievements = ?,
        parsed_resume = ?,
        processing_status = 'scoring',
        updated_at = ?
      WHERE id = ?`
    )
    .bind(
      parsed.name || 'Unknown Candidate',
      parsed.email ?? null,
      parsed.phone ?? null,
      parsed.location ?? null,
      resumeUrl,
      JSON.stringify(parsed.technical_skills),
      JSON.stringify(parsed.professional_experience),
      JSON.stringify(parsed.education_details),
      JSON.stringify(parsed.certifications),
      JSON.stringify(parsed.achievements),
      JSON.stringify(parsed),
      now,
      id
    )
    .run()
}

// ── Update candidate after scoring ───────────────────────────────────────────

export async function updateCandidateScores(
  db: D1Database,
  id: string,
  scores: ScoringResult,
  modelUsed: string
): Promise<void> {
  const now = new Date().toISOString()

  await db
    .prepare(
      `UPDATE candidates SET
        overall_score = ?,
        semantic_score = ?,
        skills_score = ?,
        experience_score = ?,
        education_score = ?,
        achievements_score = ?,
        ai_analysis = ?,
        score_attribution = ?,
        model_used = ?,
        processing_status = 'complete',
        updated_at = ?
      WHERE id = ?`
    )
    .bind(
      scores.overall_score,
      scores.semantic_score,
      scores.skills_score,
      scores.experience_score,
      scores.education_score,
      scores.achievements_score,
      scores.ai_analysis,
      scores.score_attribution,
      modelUsed,
      now,
      id
    )
    .run()
}

// ── Record the stored file ────────────────────────────────────────────────────

/**
 * Written as soon as the file is in R2, not after parsing — otherwise the
 * viewer 404s while a resume processes and for ever if processing fails.
 */
export async function setCandidateResumeUrl(db: D1Database, id: string, resumeUrl: string): Promise<void> {
  await db.prepare('UPDATE candidates SET resume_url = ? WHERE id = ?').bind(resumeUrl, id).run()
}

// ── Update candidate on error ─────────────────────────────────────────────────

export async function updateCandidateError(
  db: D1Database,
  id: string,
  error: string
): Promise<void> {
  const now = new Date().toISOString()

  await db
    .prepare(
      `UPDATE candidates SET
        processing_status = 'error',
        processing_error = ?,
        updated_at = ?
      WHERE id = ?`
    )
    .bind(error, now, id)
    .run()
}

export type ActiveProcessingStatus = 'queued' | 'parsing' | 'scoring'

/** Also bumps updated_at, which the stale sweep reads. */
export async function setProcessingStatus(db: D1Database, id: string, status: ActiveProcessingStatus): Promise<void> {
  await db
    .prepare('UPDATE candidates SET processing_status = ?, updated_at = ? WHERE id = ?')
    .bind(status, new Date().toISOString(), id)
    .run()
}

/** Marks the row error unless it already finished — a late DLQ message must not overwrite a result. */
export async function failCandidateIfActive(db: D1Database, id: string, reason: string): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE candidates SET processing_status = 'error', processing_error = ?, updated_at = ?
        WHERE id = ? AND processing_status NOT IN ('complete', 'error')`
    )
    .bind(reason, new Date().toISOString(), id)
    .run()
  return (res.meta.changes ?? 0) > 0
}

/**
 * "Add anyway" (SYN-106): a refused upload with its file goes back to queued.
 * False when the row is anything else — including a second press that lost.
 * Throws 409 when the job has the same file now, as the upload does (SYN-117):
 * a file refused twice is two failed uploads, and only one of them can be added.
 */
export async function requeueRefusedUpload(db: D1Database, id: string, companyId: string): Promise<boolean> {
  const refusals = Object.values(RESUME_REFUSALS)
  const refused = `id = ? AND company_id = ? AND processing_status = 'error' AND resume_url IS NOT NULL
          AND processing_error IN (${refusals.map(() => '?').join(', ')})`
  const sameFile = `SELECT 1 FROM candidates d WHERE d.company_id = candidates.company_id AND d.job_id = candidates.job_id
          AND d.file_hash = candidates.file_hash AND d.${NOT_A_FAILED_UPLOAD}`
  // One transaction, as in createCandidate(): the reason is read from the state that refused the change.
  const [res, same] = await db.batch([
    db.prepare(`UPDATE candidates SET processing_status = 'queued', processing_error = NULL, updated_at = ?
        WHERE ${refused} AND NOT EXISTS (${sameFile})`).bind(new Date().toISOString(), id, companyId, ...refusals),
    db.prepare(`SELECT 1 FROM candidates WHERE ${refused} AND EXISTS (${sameFile})`).bind(id, companyId, ...refusals),
  ])
  if ((res.meta.changes ?? 0) > 0) return true
  if (same.results.length) throw new AppError(DUPLICATE_FILE_MESSAGE, 409)
  return false
}

// ── Fail interrupted processing ───────────────────────────────────────────────

/** Longer than any real parse + score; a row older than this was abandoned. */
export const STALE_PROCESSING_MINUTES = 10
export const STALE_PROCESSING_MESSAGE =
  'Processing was interrupted before it finished — please upload the resume again'

/** Longer than the 24 h free-plan message retention plus the longest budget wait. */
export const QUEUED_STALE_HOURS = 25

/**
 * Run by the cron. Active rows (pending/parsing/scoring) untouched past
 * `activeBeforeIso` were abandoned mid-run; `queued` rows get the far longer
 * `queuedBeforeIso` because they legitimately wait for retries or the AI
 * budget reset. Both cutoffs are ISO strings — updated_at is toISOString().
 */
export async function failStaleProcessing(
  db: D1Database,
  cutoffs: { activeBeforeIso: string; queuedBeforeIso: string },
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE candidates SET processing_status = 'error', processing_error = ?, updated_at = ?
        WHERE (processing_status IN ('pending', 'parsing', 'scoring') AND updated_at < ?)
           OR (processing_status = 'queued' AND updated_at < ?)`
    )
    .bind(STALE_PROCESSING_MESSAGE, new Date().toISOString(), cutoffs.activeBeforeIso, cutoffs.queuedBeforeIso)
    .run()
  return res.meta.changes ?? 0
}

// ── Get single candidate ──────────────────────────────────────────────────────

export async function getCandidate(
  db: D1Database,
  id: string,
  companyId: string
): Promise<ReturnType<typeof toCandidate> | null> {
  const row = await db
    .prepare('SELECT * FROM candidates WHERE id = ? AND company_id = ? LIMIT 1')
    .bind(id, companyId)
    .first<CandidateRow>()

  return row ? toCandidate(row) : null
}

// ── Processing state of a batch of uploads ────────────────────────────────────

export interface ProcessingStatusRow {
  id: string
  processing_status: string
  processing_error: string | null
  overall_score: number | null
}

/**
 * What the upload dialog shows for each file it follows (SYN-139), for a list
 * of distinct ids. An id that is not a candidate of this company is left out.
 *
 * CROSS JOIN fixes the order: each id is looked up by primary key, so a check
 * costs the rows asked for, whatever the company's size. Written as
 * `id IN (SELECT value FROM json_each(?)) AND company_id = ?`, SQLite reads
 * every candidate of the company through the company index and filters them.
 * A list of `?` reads by primary key too, but binds one value for each id:
 * with the company id, 100 ids are 101 values, and D1 takes at most 100.
 */
export async function listProcessingStatus(db: D1Database, companyId: string, ids: string[]): Promise<ProcessingStatusRow[]> {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.processing_status, c.processing_error, c.overall_score
       FROM json_each(?) AS asked CROSS JOIN candidates AS c ON c.id = asked.value
       WHERE c.company_id = ?`,
    )
    .bind(JSON.stringify(ids), companyId)
    .all<ProcessingStatusRow>()
  return results
}

// ── List candidates ───────────────────────────────────────────────────────────

/**
 * A resume whose processing failed is a failed upload, not a candidate: it has
 * no score, usually no name, and nothing to act on (SYN-008). Every candidate
 * list and count uses this condition so the two can never disagree.
 */
export const NOT_A_FAILED_UPLOAD = "processing_status != 'error'"

/**
 * The same file is not added to a job twice (SYN-117). True of a company
 * (`?`), a job (`?`) and a hash of a file (`?`) when the job has that file as
 * a row that is not a failed upload — so a file whose earlier upload failed or
 * was deleted can be sent again. A row from before the column has no hash and
 * is never "the same file".
 */
const SAME_FILE_ON_JOB = `SELECT 1 FROM candidates WHERE company_id = ? AND job_id = ? AND file_hash = ? AND ${NOT_A_FAILED_UPLOAD}`
export const DUPLICATE_FILE_MESSAGE = 'This file is already on this job, so no candidate was added.'

/**
 * Refuses (409) to act on a resume that has not been processed. Until then the
 * row has a placeholder name and no data, so moving it through the pipeline or
 * scheduling an interview would act on, and email, "Processing..." (SYN-008).
 */
export function requireProcessed(candidate: { processing_status: string }): void {
  if (candidate.processing_status === 'complete') return
  throw new AppError(
    candidate.processing_status === 'error'
      ? 'This resume could not be processed — upload it again'
      : 'This resume is still being processed — try again when it has finished',
    409,
  )
}

/** Most failed uploads returned with one list; the total is reported beside them. */
export const FAILED_UPLOADS_MAX = 50

export interface FailedUpload {
  id: string
  job_id: string
  /** The name read from the resume, or null when processing failed before it was read. */
  name: string | null
  /** The name the uploaded file had; null when none was stored (SYN-116). */
  file_name: string | null
  reason: string
  /** False when the file itself could not be stored, so there is nothing to open. */
  has_file: boolean
  /** The document check refused it and its file is stored: "Add anyway" applies (SYN-106). */
  can_add_anyway: boolean
  created_at: string
}

/**
 * What a list row carries: everything a list, a card or the pipeline board
 * shows. The parsed resume, work history, education, analysis and score
 * breakdown stay with `GET /api/candidates/:id` — screens load whole lists,
 * and those columns are most of a row's weight (SYN-070).
 */
const LIST_COLUMNS = [
  'id', 'job_id', 'company_id', 'name', 'email', 'phone', 'location', 'resume_url', 'technical_skills',
  'overall_score', 'semantic_score', 'skills_score', 'experience_score', 'education_score', 'achievements_score',
  'status', 'processing_status', 'processing_error', 'created_at', 'updated_at',
] as const satisfies readonly (keyof CandidateRow)[]

export type CandidateSummary = Omit<Pick<CandidateRow, (typeof LIST_COLUMNS)[number]>, 'technical_skills'> & {
  technical_skills: string[]
  /** The title of the row's job: the same person can be a candidate for two (SYN-035). */
  job_title: string | null
  /** Read from the parsed resume for the list's filters (SYN-112); null when it gives none. */
  years_experience: number | null
  highest_degree: DegreeLevel | null
}

/**
 * The title of a list row's job, from a job of the same company only. A
 * subquery in the select list, not a join: the list's select, filters and
 * order name their columns bare, and `jobs` has columns of the same names
 * (`id`, `company_id`, `status`, `location`, `created_at`, `updated_at`).
 */
const JOB_TITLE = '(SELECT j.title FROM jobs j WHERE j.id = candidates.job_id AND j.company_id = candidates.company_id) AS job_title'

/**
 * SQL for "this column contains the bound text", ignoring ASCII case.
 *
 * instr(), not LIKE: D1 refuses a LIKE pattern over 50 bytes ("LIKE or GLOB
 * pattern too complex" — a 500 for a long search), and LIKE reads `%` and `_`
 * in the text as wildcards. instr() has neither problem.
 *
 * ponytail: a scan of one company's rows; FTS5 when a company has tens of
 * thousands.
 */
export const containsText = (column: string): string => `instr(lower(${column}), lower(?)) > 0`

export async function listCandidates(
  db: D1Database,
  companyId: string,
  opts: { job_id?: string; status?: string; min_score?: number; search?: string; page: number; limit: number }
): Promise<{ items: CandidateSummary[]; total: number; failed_uploads: { items: FailedUpload[]; total: number } }> {
  const { job_id, status, min_score, page, limit } = opts
  const offset = (page - 1) * limit

  // Company and job scope both lists; stage and score only narrow candidates —
  // a failure has neither, and filtering must not hide it.
  const scope: string[] = ['company_id = ?']
  const scopeParams: unknown[] = [companyId]

  if (job_id) {
    scope.push('job_id = ?')
    scopeParams.push(job_id)
  }

  const conditions = [...scope, NOT_A_FAILED_UPLOAD]
  const params = [...scopeParams]

  if (status) {
    conditions.push('status = ?')
    params.push(status)
  }

  if (min_score !== undefined) {
    conditions.push('overall_score >= ?')
    params.push(min_score)
  }

  // Only processed candidates: until the resume is parsed the name column holds
  // a placeholder. The failed-uploads list below is not narrowed by the term.
  const term = opts.search?.trim()
  if (term) {
    conditions.push(`processing_status = 'complete' AND (${containsText('name')} OR ${containsText('email')})`)
    params.push(term, term)
  }

  const where = conditions.join(' AND ')

  const countResult = await db
    .prepare(`SELECT COUNT(*) as total FROM candidates WHERE ${where}`)
    .bind(...params)
    .first<{ total: number }>()

  const total = countResult?.total ?? 0

  const rows = await db
    .prepare(
      // `id` last: rows that tie on score and time must keep one order, or two
      // pages of the same list could repeat a row or skip one (SYN-070).
      // The two resume columns are read only to derive the filters' facts; the row does not carry them.
      `SELECT ${LIST_COLUMNS.join(', ')}, ${JOB_TITLE}, professional_experience, education_details FROM candidates WHERE ${where}
        ORDER BY overall_score DESC, created_at DESC, id LIMIT ? OFFSET ?`
    )
    .bind(...params, limit, offset)
    .all<Pick<CandidateRow, (typeof LIST_COLUMNS)[number] | 'professional_experience' | 'education_details'> & { job_title: string | null }>()

  const json = (text: string): unknown => { try { return JSON.parse(text) } catch { return null } }
  const now = new Date()
  const items = (rows.results ?? []).map(({ professional_experience, education_details, ...row }) => {
    return {
      ...row,
      technical_skills: (json(row.technical_skills) as string[] | null) ?? [],
      years_experience: yearsOfExperience(json(professional_experience), now),
      highest_degree: highestDegree(json(education_details)),
    }
  })

  // The name column holds a placeholder until the resume has been read.
  const failed = await db
    .prepare(
      `SELECT id, job_id, CASE WHEN parsed_resume IS NOT NULL THEN name END AS name, file_name,
              processing_error, resume_url IS NOT NULL AS has_file, created_at, COUNT(*) OVER () AS total
         FROM candidates
        WHERE ${scope.join(' AND ')} AND processing_status = 'error'
        ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .bind(...scopeParams, FAILED_UPLOADS_MAX)
    .all<{ id: string; job_id: string; name: string | null; file_name: string | null; processing_error: string | null; has_file: number; created_at: string; total: number }>()
  const failedRows = failed.results ?? []

  return {
    items,
    total,
    failed_uploads: {
      total: failedRows[0]?.total ?? 0,
      items: failedRows.map((r) => ({
        id: r.id,
        job_id: r.job_id,
        name: r.name,
        file_name: r.file_name,
        reason: r.processing_error?.trim() || 'Processing failed',
        has_file: Boolean(r.has_file),
        can_add_anyway: Boolean(r.has_file) && isResumeRefusal(r.processing_error),
        created_at: r.created_at,
      })),
    },
  }
}

// ── Update candidate status ───────────────────────────────────────────────────

export async function updateCandidateStatus(
  db: D1Database,
  id: string,
  companyId: string,
  status: string,
  actorId: string,
): Promise<ReturnType<typeof toCandidate> | null> {
  const now = new Date().toISOString()

  // The move and its audit row (SYN-056) in one transaction.
  await db.batch([
    auditCandidate(db, 'stage_changed', { companyId, actorId, candidateId: id }, { to: status }),
    db.prepare(`UPDATE candidates SET status = ?, updated_at = ? WHERE id = ? AND company_id = ?`).bind(status, now, id, companyId),
  ])

  return getCandidate(db, id, companyId)
}

/**
 * An interview moves its candidate forward (SYN-034): to `scheduled` when one
 * is scheduled, to `feedback` when its feedback is sent. Forward only — a
 * candidate already at or past that stage, and one who is hired or rejected,
 * is left exactly as they are, `updated_at` included (it is read as "when the
 * candidate last moved", SYN-013). One UPDATE, so a recruiter moving the card
 * at the same moment cannot be overwritten by a stage read a moment earlier.
 * Returns the statements, with the move's audit row, for the caller's batch.
 */
export function advanceCandidateStage(
  db: D1Database,
  id: string,
  companyId: string,
  to: 'scheduled' | 'feedback',
  actorId: string,
): D1PreparedStatement[] {
  // CANDIDATE_STAGES is in pipeline order: everything before `to` is behind it.
  const behind = CANDIDATE_STAGES.slice(0, CANDIDATE_STAGES.indexOf(to))
  // The audit row (SYN-056) first: it reads the stage the UPDATE changes.
  return [
    auditCandidate(db, 'stage_changed', { companyId, actorId, candidateId: id }, { to, from: behind }),
    db
      .prepare(
        `UPDATE candidates SET status = ?, updated_at = ?
          WHERE id = ? AND company_id = ? AND status IN (${behind.map(() => '?').join(', ')})`
      )
      .bind(to, new Date().toISOString(), id, companyId, ...behind),
  ]
}

// ── Delete candidate ──────────────────────────────────────────────────────────

export async function deleteCandidate(
  db: D1Database,
  id: string,
  companyId: string,
  actorId: string,
): Promise<{ resumeUrl: string | null } | null> {
  const row = await db
    .prepare('SELECT resume_url FROM candidates WHERE id = ? AND company_id = ? LIMIT 1')
    .bind(id, companyId)
    .first<{ resume_url: string | null }>()

  if (!row) return null

  // One transaction, emails first: the schema removes the candidate's interviews
  // with it, and an email still waiting for one of them would then be sent about
  // an interview that no longer exists — to someone who was just deleted (SYN-017).
  await db.batch([
    db
      .prepare(
        `DELETE FROM email_queue
          WHERE status = 'pending'
            AND CASE WHEN json_valid(template_data) THEN json_extract(template_data, '$.interviewId') END
                IN (SELECT id FROM interviews WHERE candidate_id = ? AND company_id = ?)`,
      )
      .bind(id, companyId),
    // Before the DELETE: the row copies the candidate's job (SYN-056).
    auditCandidate(db, 'candidate_deleted', { companyId, actorId, candidateId: id }),
    db.prepare('DELETE FROM candidates WHERE id = ? AND company_id = ?').bind(id, companyId),
  ])

  return { resumeUrl: row.resume_url }
}
