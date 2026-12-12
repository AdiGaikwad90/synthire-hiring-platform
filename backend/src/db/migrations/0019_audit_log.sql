-- SYN-056: an audit log — who did what to which candidate, and when.
--
-- One row per action: a resume added, a stage changed, an interview
-- scheduled, feedback sent, a candidate deleted. The dashboard's activity feed
-- reads it (GET /api/analytics/activity). Names are not copied here: the feed
-- joins them at read time, so a deleted candidate's name goes with the row.
-- candidate_id, job_id and actor_id have no foreign key on purpose: a row
-- outlives what it describes.
CREATE TABLE IF NOT EXISTS audit_log (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  actor_id     TEXT,
  action       TEXT NOT NULL CHECK (action IN ('candidate_added', 'stage_changed', 'interview_scheduled', 'feedback_submitted', 'candidate_deleted')),
  candidate_id TEXT,
  job_id       TEXT,
  from_stage   TEXT,
  to_stage     TEXT,
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_log_company_time ON audit_log(company_id, created_at);

-- The feed used to show each processed candidate's latest update. So that it
-- does not start empty, each processed candidate gets the rows that feed
-- implied: added (at created_at) and, past New, moved to its stage (at
-- updated_at). No actor: nobody recorded one. The ids are fixed, so running
-- these again adds nothing.
INSERT OR IGNORE INTO audit_log (id, company_id, actor_id, action, candidate_id, job_id, created_at)
  SELECT 'backfill-added-' || id, company_id, NULL, 'candidate_added', id, job_id, strftime('%Y-%m-%dT%H:%M:%fZ', created_at)
    FROM candidates WHERE processing_status = 'complete';

INSERT OR IGNORE INTO audit_log (id, company_id, actor_id, action, candidate_id, job_id, to_stage, created_at)
  SELECT 'backfill-stage-' || id, company_id, NULL, 'stage_changed', id, job_id, status, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)
    FROM candidates WHERE processing_status = 'complete' AND status <> 'new';
