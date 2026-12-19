-- Deleted comments --------------------------------------------------------------------------
-- A comment its author deletes leaves a mark in its place ("deleted"); one an admin deletes goes,
-- with a mark only where replies still hang under it. Either way its content stays (body, files,
-- references, history), so an admin can read it and restore it; a deleted post still takes its whole
-- thread with it. Rows deleted before this kept nothing: deleted_by stays NULL and they can't come back.
ALTER TABLE entries
    ADD COLUMN deleted_by      text   CONSTRAINT entries_deleted_by CHECK (deleted_by IN ('author', 'admin')),
    ADD COLUMN deleted_by_user bigint REFERENCES users (id) ON DELETE SET NULL,
    -- An admin brought it back (the last time): shown with it, kept through later edits.
    ADD COLUMN restored_at     timestamptz,
    ADD COLUMN restored_by     bigint REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE entries ADD CONSTRAINT entries_deleted_by_shape
    CHECK (deleted_by IS NULL OR (deleted_at IS NOT NULL AND parent_id IS NOT NULL));

-- The admin's list of deleted comments, newest deletion first.
CREATE INDEX entries_deleted_replies_idx ON entries (deleted_at DESC, id DESC)
    WHERE deleted_at IS NOT NULL AND parent_id IS NOT NULL;
