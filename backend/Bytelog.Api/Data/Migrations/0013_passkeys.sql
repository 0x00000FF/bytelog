-- Passkeys (WebAuthn): sign in without a password, or as the second step after one.
ALTER TABLE users ADD COLUMN webauthn_handle bytea UNIQUE;   -- random user handle, set with the first passkey

CREATE TABLE passkeys (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id       bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    credential_id bytea       NOT NULL UNIQUE,
    public_key    bytea       NOT NULL,
    sign_count    bigint      NOT NULL DEFAULT 0,
    transports    text[],
    aaguid        uuid,
    backed_up     boolean     NOT NULL DEFAULT false,
    name          text        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_used_at  timestamptz
);
CREATE INDEX passkeys_user_idx ON passkeys (user_id);

ALTER TABLE login_events DROP CONSTRAINT login_events_method_check;
ALTER TABLE login_events ADD CONSTRAINT login_events_method_check CHECK (method IN ('password', 'sns', '2fa', 'passkey'));
