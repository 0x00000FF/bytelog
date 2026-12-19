-- Automatic translation of posts. A post names the language it is written in and the languages
-- it should be translated into; each translation is made in the background by an LLM from the
-- post's current revision. Tags and category names stay as they are.
ALTER TABLE entries
    ADD COLUMN lang         text   CHECK (lang IN ('ko', 'en', 'ja')),
    ADD COLUMN translate_to text[] NOT NULL DEFAULT '{}';

-- pending: waiting for (re)translation of source_revision; done: title/body hold it;
-- failed: error holds a short code. A row of an older revision is re-queued, never shown as current.
CREATE TABLE entry_translations (
    entry_id        bigint      NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    lang            text        NOT NULL CHECK (lang IN ('ko', 'en', 'ja')),
    title           text,
    body            text        NOT NULL DEFAULT '',
    status          text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
    source_revision integer     NOT NULL,
    model           text,
    error           text,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (entry_id, lang)
);
CREATE INDEX entry_translations_pending_idx ON entry_translations (entry_id) WHERE status = 'pending';
