-- Search ------------------------------------------------------------------
-- PostgreSQL's built-in full-text search has no Korean parser, so search is
-- substring matching (ILIKE) backed by trigram indexes. Protected entries
-- have an empty body, so only their plain title, tags and category match.
-- Creating the extension needs a role allowed to do so (e.g. the database owner
-- on PostgreSQL 13+ for trusted extensions such as pg_trgm).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX entries_search_trgm_idx ON entries
    USING gin ((coalesce(title, '') || ' ' || body) gin_trgm_ops)
    WHERE deleted_at IS NULL;

CREATE INDEX tags_name_trgm_idx ON tags USING gin (name gin_trgm_ops);
