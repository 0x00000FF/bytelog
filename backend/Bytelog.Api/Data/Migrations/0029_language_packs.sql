-- Language packs. The built-in ones (ko, en, ja) ship with the frontend; their rows hold only the
-- admin's changes to them. Other packs hold their own texts and name the built-in pack that missing
-- texts come from. messages is the texts as a nested object, like the frontend's packs.
CREATE TABLE language_packs (
    code       text        PRIMARY KEY CHECK (length(code) BETWEEN 2 AND 35),
    name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    base       text        NOT NULL CHECK (base IN ('ko', 'en', 'ja')),
    builtin    boolean     NOT NULL DEFAULT false,
    enabled    boolean     NOT NULL DEFAULT false,
    messages   jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(messages) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (builtin = (code IN ('ko', 'en', 'ja'))),
    CHECK (NOT builtin OR base = code)
);
INSERT INTO language_packs (code, name, base, builtin, enabled) VALUES
    ('ko', '한국어', 'ko', true, true),
    ('en', 'English', 'en', true, true),
    ('ja', '日本語', 'ja', true, true);

-- Posts may be written in, and translated into, the languages of the admin's packs too.
ALTER TABLE entries DROP CONSTRAINT IF EXISTS entries_lang_check;
ALTER TABLE entries ADD CONSTRAINT entries_lang_check
    CHECK (lang ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' AND length(lang) <= 35);
ALTER TABLE entry_translations DROP CONSTRAINT IF EXISTS entry_translations_lang_check;
ALTER TABLE entry_translations ADD CONSTRAINT entry_translations_lang_check
    CHECK (lang ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' AND length(lang) <= 35);
