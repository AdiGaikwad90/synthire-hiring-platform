-- SYN-166: a user can be removed from a company (kept as a row, so history keeps its names).
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed'));
ALTER TABLE users ADD COLUMN removed_at TEXT;

-- C6: a company with no admin gets one — its oldest recruiter.
UPDATE users SET role = 'admin'
 WHERE role = 'recruiter'
   AND NOT EXISTS (SELECT 1 FROM users a WHERE a.company_id = users.company_id AND a.role = 'admin')
   AND id = (SELECT r.id FROM users r WHERE r.company_id = users.company_id AND r.role = 'recruiter'
              ORDER BY r.created_at, r.id LIMIT 1);
