-- A protected post's access proof. The browser derives the post's key from the password and
-- sends HMAC-SHA256(key, "bytelog:access:v1"); only SHA-256 of that token is kept here. Readers
-- who present a matching token see the thread's replies; everyone else sees none and no counts.
-- Posts protected before this have none until their author unlocks them (until then their replies
-- stay with the author and admins).
ALTER TABLE entries ADD COLUMN access_hash bytea;
ALTER TABLE entries ADD CONSTRAINT entries_access_hash
    CHECK (access_hash IS NULL OR (parent_id IS NULL AND octet_length(access_hash) = 32));
