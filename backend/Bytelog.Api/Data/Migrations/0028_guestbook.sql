-- Guestbook ------------------------------------------------------------------
-- A guestbook entry is a top-level entry of its own kind: no title, category, tags, protection or
-- translation, only public or private, its body a document of paragraphs and pictures. Replies under
-- it are ordinary replies and take the kind of their thread, so every entry of a guestbook thread
-- says so itself. Lists, feeds, search, tags and statistics only take kind 'post'.
ALTER TABLE entries
    ADD COLUMN kind text NOT NULL DEFAULT 'post' CONSTRAINT entries_kind CHECK (kind IN ('post', 'guestbook'));

-- A guestbook entry has no title; a post still needs one.
ALTER TABLE entries DROP CONSTRAINT entries_root_shape;
ALTER TABLE entries ADD CONSTRAINT entries_root_shape CHECK (
    (parent_id IS NULL AND root_id IS NULL AND depth = 0 AND (title IS NOT NULL OR kind = 'guestbook'))
    OR (parent_id IS NOT NULL AND root_id IS NOT NULL AND depth > 0)
);

-- Replies in a guestbook thread are documents too (paragraphs and pictures).
ALTER TABLE entries DROP CONSTRAINT entries_doc_is_post;
ALTER TABLE entries ADD CONSTRAINT entries_doc_is_post CHECK (format = 'text' OR parent_id IS NULL OR kind = 'guestbook');

ALTER TABLE entries ADD CONSTRAINT entries_guestbook_shape CHECK (
    kind = 'post'
    OR (visibility IN ('public', 'private') AND category_id IS NULL AND ciphertext IS NULL
        AND lang IS NULL AND cardinality(translate_to) = 0)
);

-- The guestbook page: its entries, newest first.
CREATE INDEX entries_guestbook_recent_idx ON entries (created_at DESC, id DESC)
    WHERE kind = 'guestbook' AND parent_id IS NULL;

-- A draft of a new guestbook entry (one per user, like a reply's).
ALTER TABLE drafts DROP CONSTRAINT drafts_target_format;
ALTER TABLE drafts ADD CONSTRAINT drafts_target_format CHECK (target ~ '^(new|guestbook|(reply|edit):[A-Za-z0-9]{12})$');
