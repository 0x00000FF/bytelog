-- Users -----------------------------------------------------------------
CREATE TABLE users (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username      text        NOT NULL,
    password_hash text        NOT NULL,           -- PHC string, argon2id
    is_admin      boolean     NOT NULL DEFAULT false,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT users_username_format CHECK (username ~ '^[A-Za-z0-9_]{3,32}$')
);

CREATE UNIQUE INDEX users_username_lower_key ON users (lower(username));

-- Entries ---------------------------------------------------------------
-- Posts and comments are the same thing: an entry. An entry without a
-- parent is a top-level post; an entry with a parent is a reply.
-- root_id points at the top-level entry of the thread (NULL for roots).
-- Every entry has the same parts: title, body (plain text), tags, files
-- and references. Only top-level entries must have a title.
--
-- public_id is the only id exposed outside the database. It is random so
-- that 'unlisted' entries cannot be found by counting.
--
-- visibility:
--   public    listed, readable by anyone
--   unlisted  not listed anywhere, readable by anyone with the link
--   protected listed; body/references/files are encrypted in the browser
--             (PBKDF2-SHA256 -> AES-256-GCM). The server only stores the
--             ciphertext and the KDF parameters and never sees the password.
--   private   only the author can see it
CREATE TABLE entries (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id      text        NOT NULL UNIQUE,
    parent_id      bigint      REFERENCES entries (id),
    root_id        bigint      REFERENCES entries (id),
    depth          integer     NOT NULL DEFAULT 0,
    author_id      bigint      NOT NULL REFERENCES users (id),
    visibility     text        NOT NULL DEFAULT 'public',
    title          text,
    body           text        NOT NULL,
    kdf_iterations integer,
    kdf_salt       bytea,
    cipher_iv      bytea,
    ciphertext     bytea,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz,                    -- tombstone: content wiped, row kept for thread shape
    CONSTRAINT entries_public_id_format CHECK (public_id ~ '^[A-Za-z0-9]{12}$'),
    CONSTRAINT entries_visibility CHECK (visibility IN ('public', 'unlisted', 'protected', 'private')),
    CONSTRAINT entries_root_shape CHECK (
        (parent_id IS NULL AND root_id IS NULL AND depth = 0 AND title IS NOT NULL)
        OR (parent_id IS NOT NULL AND root_id IS NOT NULL AND depth > 0)
    ),
    CONSTRAINT entries_protection CHECK (
        deleted_at IS NOT NULL
        OR (visibility = 'protected') = (kdf_iterations IS NOT NULL AND kdf_salt IS NOT NULL
                                         AND cipher_iv IS NOT NULL AND ciphertext IS NOT NULL)
    ),
    CONSTRAINT entries_protected_has_no_plain_body CHECK (visibility <> 'protected' OR body = '')
);

-- Front page: listed top-level entries, newest first.
CREATE INDEX entries_roots_recent_idx ON entries (created_at DESC, id DESC)
    WHERE parent_id IS NULL AND deleted_at IS NULL AND visibility IN ('public', 'protected');
CREATE INDEX entries_author_recent_idx ON entries (author_id, created_at DESC) WHERE parent_id IS NULL;
CREATE INDEX entries_root_id_idx   ON entries (root_id, created_at);
CREATE INDEX entries_parent_id_idx ON entries (parent_id);

-- Tags ------------------------------------------------------------------
CREATE TABLE tags (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name       text        NOT NULL UNIQUE,         -- normalized: NFC, lower-case
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE entry_tags (
    entry_id bigint  NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    tag_id   bigint  NOT NULL REFERENCES tags (id),
    position integer NOT NULL,
    PRIMARY KEY (entry_id, tag_id)
);

CREATE INDEX entry_tags_tag_id_idx ON entry_tags (tag_id, entry_id);

-- Files -----------------------------------------------------------------
-- Uploaded first (owned by the uploader), then attached to entries.
-- Bytes live in file storage under the file id. Files of protected entries
-- are uploaded already encrypted; their real name and type live inside the
-- entry's ciphertext.
CREATE TABLE files (
    id           uuid        PRIMARY KEY,
    uploader_id  bigint      NOT NULL REFERENCES users (id),
    file_name    text        NOT NULL,
    content_type text        NOT NULL,             -- sniffed by the server, never taken from the client
    encrypted    boolean     NOT NULL DEFAULT false, -- encrypted in the browser for a protected entry
    size_bytes   bigint      NOT NULL,
    sha256       bytea       NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX files_uploader_id_idx ON files (uploader_id, created_at);

CREATE TABLE entry_files (
    entry_id bigint  NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    file_id  uuid    NOT NULL REFERENCES files (id),
    position integer NOT NULL,
    PRIMARY KEY (entry_id, file_id)
);

CREATE INDEX entry_files_file_id_idx ON entry_files (file_id);

-- References ------------------------------------------------------------
-- Either an external http(s) URL or another entry. Protected entries keep
-- their references inside the ciphertext instead.
CREATE TABLE entry_references (
    entry_id        bigint  NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    position        integer NOT NULL,
    target_entry_id bigint  REFERENCES entries (id),
    url             text,
    label           text,
    PRIMARY KEY (entry_id, position),
    CONSTRAINT entry_references_one_target CHECK ((target_entry_id IS NULL) <> (url IS NULL))
);

CREATE INDEX entry_references_target_idx ON entry_references (target_entry_id)
    WHERE target_entry_id IS NOT NULL;
