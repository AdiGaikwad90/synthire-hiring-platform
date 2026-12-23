import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import { nanoid } from 'nanoid'
import type { Env } from '../../types/bindings'
import { reportError } from '../../services/observability/report'

export const AUDIT_ACTIONS = ['candidate_added', 'stage_changed', 'interview_scheduled', 'feedback_submitted', 'candidate_deleted',
  'job_created', 'job_changed', 'job_deleted', 'interview_cancelled', 'interview_moved', 'interviewer_assigned',
  'invitation_sent', 'invitation_accepted', 'invitation_withdrawn', 'role_changed', 'member_removed', 'member_restored',
  'password_changed', 'signed_out_everywhere'] as const
export type AuditAction = (typeof AUDIT_ACTIONS)[number]

/** What the dashboard's feed shows: the five actions on a candidate. Written out, not a slice of AUDIT_ACTIONS. */
export const FEED_ACTIONS = ['candidate_added', 'stage_changed', 'interview_scheduled', 'feedback_submitted', 'candidate_deleted'] as const satisfies readonly AuditAction[]
export type FeedAction = (typeof FEED_ACTIONS)[number]

/**
 * A condition for a statement of a batch: `sql` is a boolean SQL expression, `binds` its values.
 * `sql` is fixed text written in the code, never built from a request value: every value goes in `binds`.
 */
export type When = { sql: string; binds: unknown[] }

/**
 * One audit row as a statement. With `when`, the row is written only while the
 * condition holds: give it the condition of the change itself and put this
 * statement BEFORE the change in the batch. `when.sql` goes into the statement
 * as it is, so it is fixed SQL written in the code, never built from a request
 * value; every value goes in `when.binds`.
 */
export function auditEvent(
  db: D1Database,
  e: {
    companyId: string; actorId: string | null; action: AuditAction
    target: { type: 'job' | 'interview' | 'user' | 'invitation'; id: string }
    candidateId?: string | null; jobId?: string | null
    detail?: Record<string, string | number | null>
  },
  when?: When,
): D1PreparedStatement {
  const binds = [
    nanoid(), e.companyId, e.actorId, e.action, e.target.type, e.target.id, e.candidateId ?? null, e.jobId ?? null,
    e.detail ? JSON.stringify(e.detail) : null, new Date().toISOString(),
  ]
  const cols = 'id, company_id, actor_id, action, target_type, target_id, candidate_id, job_id, detail, created_at'
  const sql = when
    ? `INSERT INTO audit_log (${cols}) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`
    : `INSERT INTO audit_log (${cols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  return db.prepare(sql).bind(...binds, ...(when?.binds ?? []))
}

/**
 * The caller's row about a change already saved (P8: a job made, changed or
 * deleted; an interview cancelled or moved). Call it only after the change
 * succeeded. The change stands either way, so a failure — building the row
 * included — is reported and never answered, as the upload does with its row
 * (SYN-056). It never throws.
 */
export async function auditAfter(
  c: Context<{ Bindings: Env }>,
  e: Omit<Parameters<typeof auditEvent>[1], 'companyId' | 'actorId'>,
): Promise<void> {
  try {
    const { sub, company_id: companyId } = c.get('user')
    await auditEvent(c.env.DB, { ...e, companyId, actorId: sub }).run()
  } catch (err) {
    reportError(c.env, c.executionCtx, err, {
      where: 'fetch', method: c.req.method, path: c.req.path, companyId: c.get('user')?.company_id,
      extra: { doing: 'recording an audit row', action: e.action, targetId: e.target.id },
    })
  }
}

/** One row of `GET /api/audit-log` (SYN-172). A name is null when its row is gone or is not of the company. */
export interface AuditItem {
  id: string; action: string; actorId: string | null; actorName: string | null
  targetType: string | null; targetId: string | null; targetName: string | null
  candidateId: string | null; candidateName: string | null; jobId: string | null; jobTitle: string | null
  fromStage: string | null; toStage: string | null; detail: Record<string, unknown> | null; createdAt: string
}

/** A stored `detail`: a JSON object, or null for anything else (invalid JSON, a string, an array, a number). */
function toDetail(text: string | null): Record<string, unknown> | null {
  if (text === null) return null
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * One page of the company's audit log, newest first, and the count of all its
 * rows. `rowid` breaks a tie on `created_at`, so a row is never on two pages.
 * Every name is joined at read time from a row of the same company (SYN-092);
 * `targetName` is a member's name, for a `user` target only. The count and the
 * page are one batch, so they agree.
 */
export async function listAuditLog(
  db: D1Database,
  companyId: string,
  opts: { page: number; limit: number },
): Promise<{ items: AuditItem[]; total: number }> {
  const [count, rows] = await db.batch([
    db.prepare('SELECT COUNT(*) AS total FROM audit_log WHERE company_id = ?').bind(companyId),
    db.prepare(
      `SELECT a.id, a.action, a.actor_id AS actorId, u.name AS actorName,
              a.target_type AS targetType, a.target_id AS targetId, m.name AS targetName,
              a.candidate_id AS candidateId, c.name AS candidateName, a.job_id AS jobId, j.title AS jobTitle,
              a.from_stage AS fromStage, a.to_stage AS toStage, a.detail, a.created_at AS createdAt
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id AND u.company_id = a.company_id
         LEFT JOIN users m ON a.target_type = 'user' AND m.id = a.target_id AND m.company_id = a.company_id
         LEFT JOIN candidates c ON c.id = a.candidate_id AND c.company_id = a.company_id
         LEFT JOIN jobs j ON j.id = a.job_id AND j.company_id = a.company_id
        WHERE a.company_id = ?
        ORDER BY a.created_at DESC, a.rowid DESC
        LIMIT ? OFFSET ?`,
    ).bind(companyId, opts.limit, (opts.page - 1) * opts.limit),
  ])
  const total = (count.results[0] as { total: number } | undefined)?.total ?? 0
  const items = (rows.results as (Omit<AuditItem, 'detail'> & { detail: string | null })[]).map((r) => ({ ...r, detail: toDetail(r.detail) }))
  return { items, total }
}

/**
 * One `audit_log` row about a candidate (SYN-056), as a statement to batch with
 * the action itself, so the row and the action commit together. It copies the
 * candidate's job and, for a move, the stage the candidate leaves. It writes
 * nothing when the candidate is not in the company, or — for a move — is in
 * `move.to` already, or not in one of `move.from` when that is given (put it
 * before the UPDATE in the batch: it reads the stage the UPDATE is about to change).
 */
export function auditCandidate(
  db: D1Database,
  action: FeedAction,
  e: { companyId: string; actorId: string; candidateId: string },
  move?: { to: string; from?: readonly string[] },
): D1PreparedStatement {
  const fromIn = !move ? '' : move.from ? ` AND status IN (${move.from.map(() => '?').join(', ')})` : ' AND status <> ?'
  return db
    .prepare(
      `INSERT INTO audit_log (id, company_id, actor_id, action, target_type, target_id, candidate_id, job_id, from_stage, to_stage, created_at)
       SELECT ?, company_id, ?, ?, 'candidate', id, id, job_id, ${move ? 'status' : 'NULL'}, ?, ?
         FROM candidates WHERE id = ? AND company_id = ?${fromIn}`,
    )
    .bind(nanoid(), e.actorId, action, move?.to ?? null, new Date().toISOString(), e.candidateId, e.companyId, ...(!move ? [] : move.from ?? [move.to]))
}
