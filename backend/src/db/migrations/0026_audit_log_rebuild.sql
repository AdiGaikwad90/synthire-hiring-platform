-- SYN-172: the audit log holds any action, and says what it was about.
--
-- 0019 limited `action` to five candidate actions with a CHECK, and a row could
-- only be about a candidate. Now an action can be about a job, an interview, a
-- user or an invitation: target_type and target_id say what, detail holds
-- extra values as JSON. SQLite cannot drop a CHECK, so the table is rebuilt
-- (as in 0003): new table, copy, drop, rename, index.
--
-- Foreign keys are as in 0019: only company_id references another table
-- (companies, ON DELETE CASCADE: a company's rows go with it). actor_id,
-- candidate_id and job_id have none on purpose: a row outlives what it
-- describes. actor_id stays nullable (the backfilled rows have no actor).
PRAGMA foreign_keys = OFF;

CREATE TABLE audit_log_new (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  actor_id     TEXT,
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  candidate_id TEXT,
  job_id       TEXT,
  from_stage   TEXT,
  to_stage     TEXT,
  detail       TEXT,
  created_at   TEXT NOT NULL
);

-- In rowid order: the activity feed breaks ties on created_at by rowid.
INSERT INTO audit_log_new (id, company_id, actor_id, action, target_type, target_id, candidate_id, job_id, from_stage, to_stage, detail, created_at)
  SELECT id, company_id, actor_id, action, 'candidate', candidate_id, candidate_id, job_id, from_stage, to_stage, NULL, created_at
  FROM audit_log ORDER BY rowid;

DROP TABLE audit_log;
ALTER TABLE audit_log_new RENAME TO audit_log;

CREATE INDEX IF NOT EXISTS idx_audit_log_company_time ON audit_log(company_id, created_at);

PRAGMA foreign_keys = ON;
