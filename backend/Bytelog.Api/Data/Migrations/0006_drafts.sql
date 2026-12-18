-- Drafts -------------------------------------------------------------------
-- Unpublished composer state, private to its owner. The server does not
-- interpret data; drafts of protected entries arrive sealed (encrypted in
-- the browser with the entry's password) and stay that way.
--   target: 'new' (many allowed), 'reply:<public id>' or 'edit:<public id>'
--           (one per user and target)
CREATE TABLE drafts (
    id         uuid        PRIMARY KEY,
    user_id    bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    target     text        NOT NULL,
    title      text,                                -- for listing only
    sealed     boolean     NOT NULL DEFAULT false,
    data       jsonb       NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT drafts_target_format CHECK (target ~ '^(new|(reply|edit):[A-Za-z0-9]{12})$')
);

CREATE UNIQUE INDEX drafts_user_target_key ON drafts (user_id, target) WHERE target <> 'new';
CREATE INDEX drafts_user_updated_idx ON drafts (user_id, updated_at DESC);
