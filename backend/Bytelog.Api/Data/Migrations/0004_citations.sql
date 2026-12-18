-- Structured references ----------------------------------------------------
-- A reference is one of:
--   entry        another entry (label optional)
--   web          authors?, title, url
--   publication  authors, date?, title, publisher?, volume?(issue?), pages?, doi or url
-- Existing URL references become web citations titled by their label.
ALTER TABLE entry_references
    ADD COLUMN kind       text,
    ADD COLUMN authors    text,
    ADD COLUMN title      text,
    ADD COLUMN published  text,      -- YYYY, YYYY-MM or YYYY-MM-DD
    ADD COLUMN publisher  text,      -- publisher, journal or site name
    ADD COLUMN volume     text,
    ADD COLUMN issue      text,
    ADD COLUMN page_start text,
    ADD COLUMN page_end   text,
    ADD COLUMN doi        text;      -- normalized: 10.xxxx/...

UPDATE entry_references
SET kind  = CASE WHEN target_entry_id IS NOT NULL THEN 'entry' ELSE 'web' END,
    title = CASE WHEN target_entry_id IS NULL THEN coalesce(label, url) END,
    label = CASE WHEN target_entry_id IS NULL THEN NULL ELSE label END;

ALTER TABLE entry_references
    ALTER COLUMN kind SET NOT NULL,
    DROP CONSTRAINT entry_references_one_target,
    ADD CONSTRAINT entry_references_shape CHECK (
        (kind = 'entry' AND target_entry_id IS NOT NULL AND url IS NULL AND doi IS NULL)
        OR (kind = 'web' AND target_entry_id IS NULL AND url IS NOT NULL AND title IS NOT NULL AND doi IS NULL)
        OR (kind = 'publication' AND target_entry_id IS NULL AND authors IS NOT NULL AND title IS NOT NULL
            AND NOT (url IS NOT NULL AND doi IS NOT NULL))
    ),
    ADD CONSTRAINT entry_references_pages CHECK (page_end IS NULL OR page_start IS NOT NULL);
