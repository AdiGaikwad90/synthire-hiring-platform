import type { D1Database } from '@cloudflare/workers-types'
import { NOT_A_FAILED_UPLOAD } from './candidates'
import { FEED_ACTIONS, type AuditAction } from './audit'

// Funnel: candidate counts per status for a company
export async function getFunnelData(
  db: D1Database,
  companyId: string
): Promise<{ status: string; count: number }[]> {
  const result = await db
    .prepare(
      `SELECT status, COUNT(*) as count FROM candidates WHERE company_id=? AND ${NOT_A_FAILED_UPLOAD} GROUP BY status ORDER BY count DESC`
    )
    .bind(companyId)
    .all<{ status: string; count: number }>()

  return result.results
}

/**
 * Average days from resume upload to hire, by the month of the hire: the 12
 * newest months that have one, **oldest first**. The screens draw this as a
 * line, point after point — newest first made the trend run backwards and put
 * the "latest" marker on the oldest month (SYN-075). The inner query picks the
 * newest 12; the outer one puts them in reading order. A row whose dates
 * cannot be read is left out: it would be a point with no month.
 */
export async function getTimeToHireData(
  db: D1Database,
  companyId: string
): Promise<{ month: string; avg_days: number; count: number }[]> {
  const result = await db
    .prepare(
      `SELECT month, avg_days, count FROM (
         SELECT strftime('%Y-%m', updated_at) as month,
                ROUND(AVG(CAST(julianday(updated_at) - julianday(created_at) AS REAL)), 1) as avg_days,
                COUNT(*) as count
         FROM candidates
         WHERE company_id=? AND status='hired'
           AND julianday(updated_at) IS NOT NULL AND julianday(created_at) IS NOT NULL
         GROUP BY month
         ORDER BY month DESC
         LIMIT 12
       ) ORDER BY month ASC`
    )
    .bind(companyId)
    .all<{ month: string; avg_days: number; count: number }>()

  return result.results
}

// Summary stats for the dashboard
export async function getAnalyticsSummary(
  db: D1Database,
  companyId: string
): Promise<{
  total_candidates: number
  total_interviews: number
  total_hired: number
  avg_score: number
  avg_time_to_hire_days: number
  active_jobs: number
}> {
  const [
    candidatesResult,
    interviewsResult,
    hiredResult,
    avgScoreResult,
    avgTimeToHireResult,
    activeJobsResult,
  ] = await db.batch([
    db.prepare(`SELECT COUNT(*) as count FROM candidates WHERE company_id=? AND ${NOT_A_FAILED_UPLOAD}`).bind(companyId),
    // A cancelled interview did not happen (SYN-110).
    db.prepare("SELECT COUNT(*) as count FROM interviews WHERE company_id=? AND status <> 'cancelled'").bind(companyId),
    db
      .prepare(`SELECT COUNT(*) as count FROM candidates WHERE company_id=? AND status='hired' AND ${NOT_A_FAILED_UPLOAD}`)
      .bind(companyId),
    db
      .prepare(
        'SELECT ROUND(AVG(overall_score), 1) as avg_score FROM candidates WHERE company_id=? AND overall_score IS NOT NULL'
      )
      .bind(companyId),
    db
      .prepare(
        `SELECT ROUND(AVG(CAST(julianday(updated_at) - julianday(created_at) AS REAL)), 1) as avg_days
         FROM candidates
         WHERE company_id=? AND status='hired'`
      )
      .bind(companyId),
    db
      .prepare("SELECT COUNT(*) as count FROM jobs WHERE company_id=? AND status='active'")
      .bind(companyId),
  ])

  const candidates = candidatesResult.results[0] as { count: number } | undefined
  const interviews = interviewsResult.results[0] as { count: number } | undefined
  const hired = hiredResult.results[0] as { count: number } | undefined
  const avgScore = avgScoreResult.results[0] as { avg_score: number | null } | undefined
  const avgTimeToHire = avgTimeToHireResult.results[0] as { avg_days: number | null } | undefined
  const activeJobs = activeJobsResult.results[0] as { count: number } | undefined

  return {
    total_candidates: candidates?.count ?? 0,
    total_interviews: interviews?.count ?? 0,
    total_hired: hired?.count ?? 0,
    avg_score: avgScore?.avg_score ?? 0,
    avg_time_to_hire_days: avgTimeToHire?.avg_days ?? 0,
    active_jobs: activeJobs?.count ?? 0,
  }
}

/** One row of the dashboard's activity feed: an `audit_log` row with its names (SYN-056). */
export interface ActivityItem {
  id: string
  action: AuditAction
  /** Null for a row written before the log recorded actors. */
  actorName: string | null
  candidateId: string | null
  /** Null once the candidate is deleted: the name is not kept. */
  candidateName: string | null
  jobTitle: string | null
  fromStage: string | null
  toStage: string | null
  createdAt: string
}

/**
 * The newest 20 actions of a company. Names are joined at read time, each from
 * a row of the same company (SYN-092). A resume being added shows only once it
 * is processed: before that the candidate has no name, and a failed upload
 * never gets one. Once the candidate is deleted, its "added" row shows again,
 * unnamed.
 */
export async function getRecentActivity(db: D1Database, companyId: string): Promise<ActivityItem[]> {
  const result = await db
    .prepare(
      `SELECT a.id, a.action, u.name AS actorName, a.candidate_id AS candidateId, c.name AS candidateName,
              j.title AS jobTitle, a.from_stage AS fromStage, a.to_stage AS toStage, a.created_at AS createdAt
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id AND u.company_id = a.company_id
         LEFT JOIN candidates c ON c.id = a.candidate_id AND c.company_id = a.company_id
         LEFT JOIN jobs j ON j.id = a.job_id AND j.company_id = a.company_id
        WHERE a.company_id = ? AND a.action IN (${FEED_ACTIONS.map(() => '?').join(', ')})
          AND (a.action <> 'candidate_added' OR c.processing_status = 'complete' OR c.id IS NULL)
        ORDER BY a.created_at DESC, a.rowid DESC
        LIMIT 20`
    )
    .bind(companyId, ...FEED_ACTIONS)
    .all<ActivityItem>()

  return result.results
}

// Email delivery stats
export async function getEmailStats(
  db: D1Database,
  companyId: string
): Promise<{ total: number; sent: number; delivered: number; bounced: number; failed: number }> {
  const result = await db
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN status IN ('sent','delivered') THEN 1 ELSE 0 END) as sent,
         SUM(CASE WHEN status='delivered' THEN 1 ELSE 0 END) as delivered,
         SUM(CASE WHEN status='bounced' THEN 1 ELSE 0 END) as bounced,
         SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) as failed
       FROM email_logs
       WHERE company_id=?`
    )
    .bind(companyId)
    .first<{
      total: number
      sent: number
      delivered: number
      bounced: number
      failed: number
    }>()

  return {
    total: result?.total ?? 0,
    sent: result?.sent ?? 0,
    delivered: result?.delivered ?? 0,
    bounced: result?.bounced ?? 0,
    failed: result?.failed ?? 0,
  }
}

/**
 * Candidates per source (SYN-041), with the hires and the average score among
 * them; largest first, candidates with no source last. A failed upload is not a
 * candidate; one still processing counts, with no score yet.
 */
export async function getSourceBreakdown(
  db: D1Database,
  companyId: string
): Promise<{ source: string | null; candidates: number; hired: number; avg_score: number | null }[]> {
  const result = await db
    .prepare(
      `SELECT source, COUNT(*) AS candidates, SUM(status = 'hired') AS hired, ROUND(AVG(overall_score), 1) AS avg_score
         FROM candidates
        WHERE company_id = ? AND ${NOT_A_FAILED_UPLOAD}
        GROUP BY source
        ORDER BY source IS NULL, candidates DESC, source`
    )
    .bind(companyId)
    .all<{ source: string | null; candidates: number; hired: number; avg_score: number | null }>()

  return result.results
}

/**
 * Feedback per interview round (SYN-041): how much was sent and how much
 * recommends hiring (`yes` or `strong_yes`). One row per piece of feedback, so
 * two interviewers on one interview count twice. Rounds in Settings' order
 * (position, then the oldest first); an
 * interview with no round of this company is the last row, with a null round.
 */
export async function getRoundFeedback(
  db: D1Database,
  companyId: string
): Promise<{ round_id: string | null; round: string | null; feedback: number; recommended: number }[]> {
  const result = await db
    .prepare(
      `SELECT t.id AS round_id, t.name AS round, COUNT(*) AS feedback,
              SUM(f.recommendation IN ('yes', 'strong_yes')) AS recommended
         FROM interview_feedback f
         JOIN interviews i ON i.id = f.interview_id AND i.company_id = ?
         LEFT JOIN interview_types t ON t.id = i.interview_type_id AND t.company_id = i.company_id
        GROUP BY t.id
        ORDER BY t.id IS NULL, t.position, t.created_at, t.id`
    )
    .bind(companyId)
    .all<{ round_id: string | null; round: string | null; feedback: number; recommended: number }>()

  return result.results
}
