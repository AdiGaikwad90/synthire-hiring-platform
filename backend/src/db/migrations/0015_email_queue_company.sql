-- SYN-067: a queued email records the company it is sent for.
--
-- The queue wrote every `email_logs` row without a company, because it did not
-- know one. The log and the statistics are read per company, so both were
-- always empty, and a failed email was visible to nobody.
-- NULL stays allowed: an email that belongs to no company, and every row
-- queued before this migration.
ALTER TABLE email_queue ADD COLUMN company_id TEXT;
