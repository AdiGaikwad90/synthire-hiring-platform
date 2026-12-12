-- SYN-049: the token that replaced this one when it rotated. NULL for a token
-- that is live, or was revoked by a sign-out. A reuse detection or a password
-- reset clears it on every token of the user. A replaced token presented again
-- (after a short grace) signs every session of the user out.
ALTER TABLE refresh_tokens ADD COLUMN replaced_by TEXT;
