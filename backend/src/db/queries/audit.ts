import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { nanoid } from 'nanoid'

export type AuditAction = 'candidate_added' | 'stage_changed' | 'interview_scheduled' | 'feedback_submitted' | 'candidate_deleted'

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
  action: AuditAction,
  e: { companyId: string; actorId: string; candidateId: string },
  move?: { to: string; from?: readonly string[] },
): D1PreparedStatement {
  const fromIn = !move ? '' : move.from ? ` AND status IN (${move.from.map(() => '?').join(', ')})` : ' AND status <> ?'
  return db
    .prepare(
      `INSERT INTO audit_log (id, company_id, actor_id, action, candidate_id, job_id, from_stage, to_stage, created_at)
       SELECT ?, company_id, ?, ?, id, job_id, ${move ? 'status' : 'NULL'}, ?, ?
         FROM candidates WHERE id = ? AND company_id = ?${fromIn}`,
    )
    .bind(nanoid(), e.actorId, action, move?.to ?? null, new Date().toISOString(), e.candidateId, e.companyId, ...(!move ? [] : move.from ?? [move.to]))
}
