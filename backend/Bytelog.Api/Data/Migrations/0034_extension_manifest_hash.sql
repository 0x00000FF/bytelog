-- The SHA-256 of the manifest.json an extension was installed from (lower-case hex): a package of
-- the same version installs again only when it is the same package. Null for what was installed
-- before this was kept (and the built-in theme): any package of that version is then a new one.
ALTER TABLE extensions ADD COLUMN manifest_sha256 text CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$');
