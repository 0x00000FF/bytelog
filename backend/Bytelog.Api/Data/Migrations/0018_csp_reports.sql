-- Content-Security-Policy violation reports, aggregated: one row per (directive, blocked) with how
-- often and when it happened. Only origins are kept (or inline / eval / wasm-eval), never full
-- URLs; the page is a path without query. The API keeps the newest 500 rows.
CREATE TABLE csp_reports (
    id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    directive     text        NOT NULL,
    blocked       text        NOT NULL,
    count         bigint      NOT NULL DEFAULT 1,
    first_seen    timestamptz NOT NULL DEFAULT now(),
    last_seen     timestamptz NOT NULL DEFAULT now(),
    document_path text,
    source_origin text,
    UNIQUE (directive, blocked)
);
CREATE INDEX csp_reports_last_seen_idx ON csp_reports (last_seen DESC);
