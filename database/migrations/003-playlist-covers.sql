-- Playlist covers, and the choice to copy them. The app runs this by itself when it starts.
-- It keeps everything, and does nothing when it was done before.
SELECT pg_advisory_xact_lock(4217); -- the web and PC copies may start together

-- A cover is part of a saved copy, so it goes when the copy expires or is deleted.
CREATE TABLE IF NOT EXISTS playlist_covers (
  playlist_id  bigint PRIMARY KEY REFERENCES playlists ON DELETE CASCADE,
  image        bytea NOT NULL CHECK (octet_length(image) <= 262144), -- a square JPEG
  hash         text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE transfers  ADD COLUMN IF NOT EXISTS copy_cover boolean NOT NULL DEFAULT false;
ALTER TABLE transfers  ADD COLUMN IF NOT EXISTS cover_status text CHECK (cover_status IN ('copied', 'unchanged', 'failed'));
ALTER TABLE transfers  ADD COLUMN IF NOT EXISTS cover_error text;
ALTER TABLE sync_rules ADD COLUMN IF NOT EXISTS copy_cover boolean NOT NULL DEFAULT false;
ALTER TABLE sync_rules ADD COLUMN IF NOT EXISTS cover_hash text; -- the cover it sent last
