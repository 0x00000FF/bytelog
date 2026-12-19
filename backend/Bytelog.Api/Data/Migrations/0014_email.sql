-- Email addresses for local accounts, verified by a link. users.email is the verified (or, for SNS
-- accounts and guests, the given) address; pending_email waits for its link to be followed.
ALTER TABLE users
    ADD COLUMN email_verified_at timestamptz,
    ADD COLUMN pending_email     text;

-- A verified address belongs to one local account.
CREATE UNIQUE INDEX users_verified_email_key ON users (lower(email))
    WHERE kind = 'local' AND email_verified_at IS NOT NULL;

-- One-time links: SHA-256 of the token, never the token itself.
CREATE TABLE email_tokens (
    token_hash bytea       PRIMARY KEY,
    user_id    bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    email      text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz
);
CREATE INDEX email_tokens_user_idx ON email_tokens (user_id);
