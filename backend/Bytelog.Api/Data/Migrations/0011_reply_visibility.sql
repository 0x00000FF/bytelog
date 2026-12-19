-- Replies no longer pick protected or unlisted. A reply is public or private (seen by its author
-- and the post's author), and it is encrypted exactly when its post is protected: the post's
-- protection decides, not the reply. Encrypted replies keep their ciphertext under 'public'.
ALTER TABLE entries DROP CONSTRAINT entries_protection;

UPDATE entries SET visibility = 'public' WHERE parent_id IS NOT NULL AND visibility IN ('unlisted', 'protected');

ALTER TABLE entries ADD CONSTRAINT entries_protection CHECK (
    deleted_at IS NOT NULL
    OR (
        (kdf_iterations IS NULL) = (ciphertext IS NULL)
        AND (kdf_salt IS NULL) = (ciphertext IS NULL)
        AND (cipher_iv IS NULL) = (ciphertext IS NULL)
        AND (parent_id IS NOT NULL OR (visibility = 'protected') = (ciphertext IS NOT NULL))
    )
);
ALTER TABLE entries ADD CONSTRAINT entries_reply_visibility CHECK (parent_id IS NULL OR visibility IN ('public', 'private'));
