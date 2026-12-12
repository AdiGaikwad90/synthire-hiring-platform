-- SYN-051: the Resend webhook accepts each svix-id once. An id is kept for a
-- day; the webhook refuses timestamps more than 5 minutes off, so an older id
-- can never come back with a valid request.
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
