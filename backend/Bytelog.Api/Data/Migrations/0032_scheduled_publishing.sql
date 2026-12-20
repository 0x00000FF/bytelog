-- Scheduled publishing ---------------------------------------------------------------------------
-- A post may wait, private, for the time it goes public (publish_at). At that time the API makes it
-- public as a new revision and dates it then; until then only its author (and admins) see it.
ALTER TABLE entries
    ADD COLUMN publish_at timestamptz,
    ADD CONSTRAINT entries_publish_at CHECK (
        publish_at IS NULL OR (visibility = 'private' AND parent_id IS NULL AND kind = 'post'));

CREATE INDEX entries_publish_due ON entries (publish_at) WHERE publish_at IS NOT NULL AND deleted_at IS NULL;
