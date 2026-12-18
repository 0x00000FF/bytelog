-- Visits (access log) --------------------------------------------------------
-- One row per page view reported by the browser. client_ip is the full address
-- (shown to admins only); visitor_hash = HMAC(key, date || ip || user agent)
-- counts unique visitors per day without comparing raw addresses. Rows older
-- than Visits:RetentionDays are deleted by a background job.
CREATE TABLE visits (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at              timestamptz NOT NULL DEFAULT now(),
    path            text        NOT NULL,
    entry_id        bigint      REFERENCES entries (id) ON DELETE SET NULL,
    referrer        text,
    referrer_host   text,
    client_ip       inet,
    user_agent      text,
    accept_language text,
    client_hints    jsonb,
    user_id         bigint      REFERENCES users (id) ON DELETE SET NULL,
    visitor_hash    bytea       NOT NULL,
    is_bot          boolean     NOT NULL DEFAULT false
);

CREATE INDEX visits_at_idx ON visits (at DESC);
CREATE INDEX visits_entry_at_idx ON visits (entry_id, at) WHERE entry_id IS NOT NULL;
