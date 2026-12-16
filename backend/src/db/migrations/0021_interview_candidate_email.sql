-- SYN-110: the address the candidate was invited at. The invitation can go to
-- an address the recruiter typed (candidate_email_override) instead of the one
-- read from the resume, and a cancellation or a new time must reach the same
-- inbox. NULL for interviews made before this column: they use the candidate's
-- own address.
ALTER TABLE interviews ADD COLUMN candidate_email TEXT;
