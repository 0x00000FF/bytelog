-- Block documents ------------------------------------------------------------
-- A post's body is either plain text ("text", every entry before this) or a block document
-- ("doc": the JSON of frontend/src/lib/doc/schema.ts, validated by the API). Comments stay text.
-- Existing rows keep "text"; a legacy post becomes a document the next time it is edited.
--
-- body_text is the document's plain text (DocText) for search, excerpts and snippets; it is
-- NULL for text bodies, where body itself is the text. Protected posts have neither.
ALTER TABLE entries
    ADD COLUMN format    text NOT NULL DEFAULT 'text' CHECK (format IN ('text', 'doc')),
    ADD COLUMN body_text text,
    ADD CONSTRAINT entries_doc_is_post CHECK (format = 'text' OR parent_id IS NULL);

-- Translations of a document are documents too.
ALTER TABLE entry_translations
    ADD COLUMN format    text NOT NULL DEFAULT 'text' CHECK (format IN ('text', 'doc')),
    ADD COLUMN body_text text;

-- Search matches the text, never the JSON around it.
DROP INDEX IF EXISTS entries_search_trgm_idx;
CREATE INDEX entries_search_trgm_idx ON entries
    USING gin ((coalesce(title, '') || ' ' || coalesce(body_text, body)) gin_trgm_ops)
    WHERE deleted_at IS NULL;
