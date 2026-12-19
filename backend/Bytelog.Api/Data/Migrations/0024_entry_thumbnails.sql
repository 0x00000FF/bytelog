-- Post thumbnails ---------------------------------------------------------------------------------
-- A document post's thumbnail for lists, cards and link previews (Open Graph): the image (or a
-- video's poster) its document picks, decoded and re-encoded by the server with no metadata, in a
-- list size and a large size. Only plain document posts have one; it is remade when the picked
-- image changes and removed when there is none. `version` goes into the URL, so it caches forever.
CREATE TABLE entry_thumbnails (
    entry_id     bigint      PRIMARY KEY REFERENCES entries (id) ON DELETE CASCADE,
    source       text        NOT NULL,
    block_id     text        NOT NULL,
    video        boolean     NOT NULL DEFAULT false,
    -- the post's shape (docShape: "text", "image" or "video") and how many images it shows
    shape        text        NOT NULL DEFAULT 'text',
    images       integer     NOT NULL DEFAULT 0,
    alt          text        NOT NULL DEFAULT '',
    version      integer     NOT NULL,
    content_type text        NOT NULL,
    width        integer     NOT NULL CHECK (width > 0),
    height       integer     NOT NULL CHECK (height > 0),
    data         bytea       NOT NULL,
    large_width  integer     NOT NULL CHECK (large_width > 0),
    large_height integer     NOT NULL CHECK (large_height > 0),
    large_data   bytea       NOT NULL,
    updated_at   timestamptz NOT NULL DEFAULT now()
);
