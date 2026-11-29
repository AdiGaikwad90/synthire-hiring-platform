-- SYN-046: each company's Neuron count per UTC day.
--
-- The count used to be one KV number for the whole service
-- (`neurons:daily:<date>`): one company's bulk upload used up the day for
-- everyone, the read-then-write could lose counts, and every count spent one
-- of KV's 1,000 daily writes (four per resume). A row per (day, company) in D1
-- gives each company its own allowance; the service total is the day's sum.
CREATE TABLE IF NOT EXISTS ai_usage (
  day         TEXT    NOT NULL,                -- 'YYYY-MM-DD' (UTC)
  company_id  TEXT    NOT NULL,                -- no foreign key: counting a call must never fail
  neurons     INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (day, company_id)
);

-- The per-company daily upload limit counts a company's rows of today on every
-- upload; without this it would read every candidate the company ever had.
CREATE INDEX IF NOT EXISTS idx_candidates_company_created ON candidates(company_id, created_at);
