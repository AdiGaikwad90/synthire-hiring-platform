-- SYN-045: reset a forgotten password with an emailed link.
-- At most one row per user: asking again replaces it. Only the SHA-256 of the
-- token is stored — the token itself exists in the emailed link alone, like a
-- refresh token or an invitation.
CREATE TABLE IF NOT EXISTS password_resets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL,                  -- ISO instants, written by the app
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  -- Set by the one request that used the link. The password change in the same
  -- transaction depends on it, so two requests in the same millisecond cannot
  -- both count as the winner.
  claim       TEXT
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
