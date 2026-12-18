-- SYN-117: a hash of the uploaded file, so the same file is not added to a job twice.
--
-- SHA-256 of the file's bytes, as hex (sha256Hex(), src/utils/hash.ts). Written
-- by POST /api/candidates/upload. NULL: every row from before this migration;
-- such a row is not compared with a new file. The index serves the one
-- question the upload asks: does this job have this file as a row that is not
-- a failed upload.
ALTER TABLE candidates ADD COLUMN file_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_candidates_job_file_hash ON candidates(job_id, file_hash);
