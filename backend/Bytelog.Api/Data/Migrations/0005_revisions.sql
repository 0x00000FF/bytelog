-- Revisions ---------------------------------------------------------------
-- entries always holds the latest version (the cache): reading an entry never
-- replays history. entry_revisions keeps how it got there:
--   * a snapshot: the whole content of that revision (revision 1, every 10th
--     revision after it, and every revision of a protected entry, since
--     ciphertext cannot be diffed);
--   * otherwise a delta from the previous revision: changed fields under "set"
--     and a line diff of the body under "body".
-- Rebuilding revision n starts at the nearest snapshot <= n, so it applies at
-- most 9 deltas. Entries created before this migration get their revision 1
-- snapshot the first time they are edited.
CREATE TABLE entry_revisions (
    entry_id    bigint      NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    revision    integer     NOT NULL,
    editor_id   bigint      NOT NULL REFERENCES users (id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    is_snapshot boolean     NOT NULL,
    data        jsonb       NOT NULL,
    PRIMARY KEY (entry_id, revision),
    CONSTRAINT entry_revisions_first_is_snapshot CHECK (revision > 1 OR is_snapshot)
);

ALTER TABLE entries ADD COLUMN revision integer NOT NULL DEFAULT 1;
