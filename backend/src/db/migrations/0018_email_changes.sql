-- SYN-091: a user changes their sign-in address through a link sent to the new one.
-- At most one row per user: asking again replaces it. Only the SHA-256 of the
-- token is stored — the token itself exists in the emailed link alone, like a
-- password reset (0013).
CREATE TABLE IF NOT EXISTS email_changes (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  new_email   TEXT NOT NULL,                  -- lower case, as users.email
  token_hash  TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL,                  -- ISO instants, written by the app
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  -- Set by the one request that used the link. The address change in the same
  -- transaction depends on it, so two requests in the same millisecond cannot
  -- both count as the winner.
  claim       TEXT
);
CREATE INDEX IF NOT EXISTS idx_email_changes_user ON email_changes(user_id);
