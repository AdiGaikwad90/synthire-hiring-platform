-- SYN-003: invite someone into a company by email.
-- One row per (company, address): inviting again replaces the token and the
-- expiry. Only the SHA-256 of the token is stored — the token itself exists in
-- the emailed link alone, like a refresh token.
CREATE TABLE IF NOT EXISTS invitations (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,                  -- trimmed, lower-cased
  role        TEXT NOT NULL DEFAULT 'interviewer',
  token_hash  TEXT NOT NULL UNIQUE,
  invited_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,                  -- ISO instants, written by the app
  expires_at  TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at  TEXT,
  UNIQUE (company_id, email)
);
CREATE INDEX IF NOT EXISTS idx_invitations_company ON invitations(company_id);
