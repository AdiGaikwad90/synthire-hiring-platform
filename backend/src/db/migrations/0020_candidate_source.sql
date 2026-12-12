-- SYN-041: where a candidate came from.
--
-- Chosen in the upload dialog, one of CANDIDATE_SOURCES (src/types/api.ts);
-- GET /api/analytics/sources counts candidates per source. NULL: not given,
-- and every candidate uploaded before this migration.
ALTER TABLE candidates ADD COLUMN source TEXT
  CHECK (source IS NULL OR source IN ('direct', 'linkedin', 'referral', 'job_board', 'agency', 'other'));
