-- Link previews for link-card blocks: what a page's head said about it, read by the server and
-- kept for a while per normalized URL, so readers never contact the linked site.
-- Thumbnails are re-encoded copies of the page's og:image (no metadata). Documents keep their id,
-- so a thumbnail outlives the preview row that found it; identical thumbnails are stored once.
CREATE TABLE link_preview_images (
    id           uuid        PRIMARY KEY,
    sha256       bytea       NOT NULL UNIQUE CHECK (octet_length(sha256) = 32),
    content_type text        NOT NULL,
    width        int         NOT NULL CHECK (width > 0),
    height       int         NOT NULL CHECK (height > 0),
    data         bytea       NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE link_previews (
    url          text        PRIMARY KEY CHECK (length(url) <= 2048),
    title        text,
    description  text,
    site_name    text,
    image_id     uuid        REFERENCES link_preview_images (id) ON DELETE SET NULL,
    fetched_at   timestamptz NOT NULL DEFAULT now()
);
