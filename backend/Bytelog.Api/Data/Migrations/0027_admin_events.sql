-- What was done to the whole site, and by whom: installation, backups and restores. Kept with the
-- site (a restore brings the old server's rows along and adds its own).
CREATE TABLE admin_events (
    id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at         timestamptz NOT NULL DEFAULT now(),
    action     text        NOT NULL CHECK (action IN ('install', 'backup', 'restore')),
    user_id    bigint      REFERENCES users (id) ON DELETE SET NULL,
    client_ip  inet,
    user_agent text,
    details    jsonb       NOT NULL DEFAULT '{}'
);
CREATE INDEX admin_events_at_idx ON admin_events (at DESC);
