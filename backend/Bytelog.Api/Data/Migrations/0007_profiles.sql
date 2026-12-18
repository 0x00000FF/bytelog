-- Profiles -----------------------------------------------------------------
-- A display name, a plain-text bio and a profile picture (an uploaded image).
ALTER TABLE users
    ADD COLUMN display_name   text,
    ADD COLUMN bio            text,
    ADD COLUMN avatar_file_id uuid REFERENCES files (id) ON DELETE SET NULL;

CREATE INDEX users_avatar_file_id_idx ON users (avatar_file_id) WHERE avatar_file_id IS NOT NULL;
