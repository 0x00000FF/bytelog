-- Poster thumbnails of embedded videos (YouTube, Vimeo), read by the server so readers never
-- contact the video site before they play: per (provider, video id), pointing at a thumbnail in
-- link_preview_images (served like link-card thumbnails).
CREATE TABLE video_posters (
    provider   text        NOT NULL CHECK (provider IN ('youtube', 'vimeo')),
    video_id   text        NOT NULL CHECK (length(video_id) <= 32),
    image_id   uuid        NOT NULL REFERENCES link_preview_images (id) ON DELETE CASCADE,
    fetched_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, video_id)
);
