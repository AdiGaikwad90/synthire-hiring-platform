-- SYN-116: the name an uploaded file had.
--
-- Failed uploads could not be told apart: the name was kept nowhere. Written
-- by POST /api/candidates/upload, cleaned by uploadedFileName()
-- (src/utils/file-name.ts). NULL: no name was sent, or nothing was left of it
-- after the cleaning, and every row from before this migration. It is in no
-- index and in no other table, so it goes with the row.
ALTER TABLE candidates ADD COLUMN file_name TEXT;
