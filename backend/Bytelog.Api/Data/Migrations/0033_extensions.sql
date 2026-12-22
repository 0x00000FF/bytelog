-- Themes and editor plugins: packages (zip) the admin installs. Their files are kept here and
-- served as they are; the server never runs them. A theme that is enabled is the one in use (only
-- one at a time); a plugin that is enabled is loaded by the site's pages.
CREATE TABLE extensions (
    kind         text        NOT NULL CHECK (kind IN ('theme', 'plugin')),
    id           text        NOT NULL CHECK (id ~ '^[a-z][a-z0-9-]{1,39}$'),
    version      text        NOT NULL CHECK (length(version) BETWEEN 5 AND 40),
    name         text        NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
    -- The normalized manifest (the built-in theme's lives in the code: '{}' here).
    manifest     jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(manifest) = 'object'),
    builtin      boolean     NOT NULL DEFAULT false,
    enabled      boolean     NOT NULL DEFAULT false,
    -- A theme's settings: { tokens, layout, variables }.
    settings     jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
    -- The package's signature as checked when it was installed; null when built in.
    signature    jsonb,
    installed_at timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, id)
);
CREATE UNIQUE INDEX extensions_one_theme ON extensions (kind) WHERE kind = 'theme' AND enabled;

CREATE TABLE extension_files (
    kind         text   NOT NULL,
    id           text   NOT NULL,
    path         text   NOT NULL CHECK (length(path) BETWEEN 1 AND 100),
    content      bytea  NOT NULL,
    sha256       text   NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    -- "sha384-<base64>", for subresource integrity.
    integrity    text   NOT NULL,
    content_type text   NOT NULL,
    PRIMARY KEY (kind, id, path),
    FOREIGN KEY (kind, id) REFERENCES extensions (kind, id) ON DELETE CASCADE
);

-- OpenPGP keys whose signatures the admin trusts (ASCII-armored public key rings).
CREATE TABLE trusted_keys (
    fingerprint text        PRIMARY KEY CHECK (fingerprint ~ '^[0-9A-F]{32,64}$'),
    user_ids    text[]      NOT NULL DEFAULT '{}',
    armored     text        NOT NULL,
    added_at    timestamptz NOT NULL DEFAULT now()
);

INSERT INTO extensions (kind, id, version, name, builtin, enabled)
VALUES ('theme', 'bytedefault', '1.0.0', 'ByteDefault', true, true);
