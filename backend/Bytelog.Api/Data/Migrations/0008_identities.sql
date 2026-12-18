-- Commenter identities -----------------------------------------------------
-- users.kind:
--   local     username + Argon2id password (the only kind with a password)
--   external  signed in with an SNS account (provider + provider_key)
--   guest     a non-member comment: a name and an email, no way to sign in
ALTER TABLE users
    ADD COLUMN kind                text NOT NULL DEFAULT 'local',
    ADD COLUMN email               text,
    ADD COLUMN provider            text,
    ADD COLUMN provider_key        text,
    ADD COLUMN external_avatar_url text,
    ALTER COLUMN password_hash DROP NOT NULL,
    ADD CONSTRAINT users_kind CHECK (kind IN ('local', 'external', 'guest')),
    ADD CONSTRAINT users_password_for_local_only CHECK ((kind = 'local') = (password_hash IS NOT NULL)),
    ADD CONSTRAINT users_external_shape CHECK ((kind = 'external') = (provider IS NOT NULL AND provider_key IS NOT NULL));

CREATE UNIQUE INDEX users_provider_key ON users (provider, provider_key) WHERE kind = 'external';

-- Who wrote what, from where: every write (revision) records the request.
ALTER TABLE entry_revisions
    ADD COLUMN client_ip       inet,
    ADD COLUMN user_agent      text,
    ADD COLUMN accept_language text,
    ADD COLUMN referer         text,
    ADD COLUMN client_hints    jsonb;

-- The address an entry was created from, for "이름(192.168.*.*)" on guest comments.
ALTER TABLE entries ADD COLUMN client_ip inet;

-- Site settings ------------------------------------------------------------
CREATE TABLE site_settings (
    key        text        PRIMARY KEY,
    value      jsonb       NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
