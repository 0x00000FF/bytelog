-- OAuth apps for SNS comment sign-in, entered by an admin. client id and secret are sealed
-- together with AES-256-GCM (SecretBox); the key is not stored in the database.
CREATE TABLE oauth_credentials (
    provider   text        PRIMARY KEY,
    sealed     bytea       NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by bigint      REFERENCES users (id) ON DELETE SET NULL
);
