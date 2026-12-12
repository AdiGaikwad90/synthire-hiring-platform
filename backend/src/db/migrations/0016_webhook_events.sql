-- SYN-051: the Resend webhook accepts each svix-id once. An id is kept for a
-- day: a captured request older than 5 minutes cannot pass the timestamp
-- check, and the day catches the provider's own retries.
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_received_at ON webhook_events(received_at);
