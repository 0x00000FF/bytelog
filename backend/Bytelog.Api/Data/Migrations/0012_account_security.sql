-- Account security: server-side sessions (revocable), sign-in history, two-step verification
-- (TOTP + recovery codes) and suspension.

ALTER TABLE users
    ADD COLUMN suspended_at        timestamptz,
    ADD COLUMN password_changed_at timestamptz,
    ADD COLUMN totp_secret         bytea,        -- sealed with SecretBox; set while 2FA is on
    ADD COLUMN totp_pending        bytea,        -- sealed; between setup and enable
    ADD COLUMN totp_enabled_at     timestamptz,
    ADD COLUMN totp_last_step      bigint;       -- last accepted time step: a code works once

-- One row per sign-in. The auth cookie carries the id; a revoked row signs that browser out.
CREATE TABLE user_sessions (
    id           uuid        PRIMARY KEY,
    user_id      bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    client_ip    inet,
    user_agent   text,
    revoked_at   timestamptz
);
CREATE INDEX user_sessions_live_idx ON user_sessions (user_id) WHERE revoked_at IS NULL;

-- SHA-256 of the normalized code; each works once.
CREATE TABLE recovery_codes (
    user_id   bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    code_hash bytea       NOT NULL,
    used_at   timestamptz,
    PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE login_events (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    bigint REFERENCES users (id) ON DELETE CASCADE,
    username   text,                 -- as typed, for attempts on unknown names
    at         timestamptz NOT NULL DEFAULT now(),
    method     text NOT NULL CHECK (method IN ('password', 'sns', '2fa')),
    result     text NOT NULL CHECK (result IN ('success', 'wrong_password', 'unknown_user', 'two_factor_failed', 'suspended')),
    client_ip  inet,
    user_agent text
);
CREATE INDEX login_events_user_idx ON login_events (user_id, at DESC);
CREATE INDEX login_events_at_idx ON login_events (at);
