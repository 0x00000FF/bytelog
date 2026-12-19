-- Category tree ---------------------------------------------------------------
-- Categories nest (at most three levels, enforced by the API). `position` is the
-- 0-based order among siblings, kept dense by the API on every move and delete.
-- Deleting a category moves its children up to its parent first, so the parent
-- reference never has to cascade.
ALTER TABLE categories
    ADD COLUMN parent_id bigint REFERENCES categories (id),
    ADD CONSTRAINT categories_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id);

-- Existing categories become roots, numbered in the order they were shown.
UPDATE categories c SET position = o.rn
FROM (SELECT id, (row_number() OVER (ORDER BY position, name, id) - 1)::integer AS rn FROM categories) o
WHERE o.id = c.id;

CREATE INDEX categories_parent_idx ON categories (parent_id, position);
