-- R2 usage counters (SYN-135).
--
-- Until this migration these two counts lived in KV, and KV allows 1,000
-- writes a day on the free plan: each upload spent three of them and each file
-- view one, and at 900 the quota guard answers 503 to every API request until
-- 00:00 UTC. D1 allows 100,000 writes a day, so the counts live here.
--
-- One row per counter. `key` is the name the counter had in KV, so the first
-- use can carry the old value over (services/storage/r2-limits.ts):
--   'r2:storage:bytes'         bytes stored in the bucket
--   'r2:ops:class_a:YYYY-MM'   uploads (PutObject) in that UTC month

CREATE TABLE IF NOT EXISTS r2_usage (
  key        TEXT PRIMARY KEY,
  value      INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
