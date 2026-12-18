-- Categories --------------------------------------------------------------
-- A flat list managed by admins. A top-level entry (a post) may belong to
-- at most one category; replies never do. Like tags, the category of a
-- protected post stays in the clear so the post can be listed under it.
CREATE TABLE categories (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    slug       text        NOT NULL UNIQUE,         -- URL key, normalized like a tag
    name       text        NOT NULL,
    position   integer     NOT NULL DEFAULT 0,      -- display order, then name
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX categories_name_lower_key ON categories (lower(name));

-- Deleting a category leaves its posts uncategorized.
ALTER TABLE entries
    ADD COLUMN category_id bigint REFERENCES categories (id) ON DELETE SET NULL,
    ADD CONSTRAINT entries_category_on_roots_only CHECK (category_id IS NULL OR parent_id IS NULL);

CREATE INDEX entries_category_recent_idx ON entries (category_id, created_at DESC, id DESC)
    WHERE parent_id IS NULL AND deleted_at IS NULL AND visibility IN ('public', 'protected');
