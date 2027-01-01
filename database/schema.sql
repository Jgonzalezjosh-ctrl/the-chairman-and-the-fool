-- Playlist transfer app: first database design (PostgreSQL 15 or newer)
-- Draft v4, 2027-01-01. Host: Neon. Uses only standard PostgreSQL.

-- 1. People ---------------------------------------------------------------
-- The six-profile limit: a profile must sit in a slot from 1 to 6,
-- and each slot can be used once. There is no login or password for now.
CREATE TABLE profiles (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slot        smallint NOT NULL UNIQUE CHECK (slot BETWEEN 1 AND 6),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Kept apart from profiles so that listing profiles stays fast.
CREATE TABLE profile_pictures (
  profile_id    bigint PRIMARY KEY REFERENCES profiles ON DELETE CASCADE,
  content_type  text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  image         bytea NOT NULL CHECK (octet_length(image) <= 524288),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Colour themes that a profile made for itself.
CREATE TABLE themes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id  bigint NOT NULL REFERENCES profiles ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  colors      jsonb NOT NULL CHECK (jsonb_typeof(colors) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, profile_id)
);
CREATE INDEX themes_profile_idx ON themes (profile_id);

-- What each profile uses: one of its own themes, or else a premade one.
CREATE TABLE profile_themes (
  profile_id  bigint PRIMARY KEY REFERENCES profiles ON DELETE CASCADE,
  premade     text NOT NULL,
  theme_id    bigint,
  FOREIGN KEY (theme_id, profile_id) REFERENCES themes (id, profile_id) ON DELETE SET NULL (theme_id)
);

-- 2. Platforms and connections --------------------------------------------
CREATE TABLE platforms (
  id                 text PRIMARY KEY,
  name               text NOT NULL,
  refresh_days       smallint NOT NULL CHECK (refresh_days > 0),
  delete_within_days smallint NOT NULL CHECK (delete_within_days >= 0),
  is_enabled         boolean NOT NULL DEFAULT true
);
INSERT INTO platforms (id, name, refresh_days, delete_within_days, is_enabled) VALUES
  ('spotify',     'Spotify',     7,  5, true),
  ('apple_music', 'Apple Music', 30, 5, true),
  ('youtube',     'YouTube Music', 28, 7, true);

CREATE TABLE connections (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id       bigint NOT NULL REFERENCES profiles ON DELETE CASCADE,
  platform_id      text NOT NULL REFERENCES platforms,
  platform_user_id text,
  display_name     text,
  market           text,
  scopes           text[] NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active','needs_sign_in','disconnected')),
  authorized_at    timestamptz NOT NULL DEFAULT now(),
  sign_in_again_by timestamptz,
  purge_by         timestamptz,
  UNIQUE (profile_id, platform_id),
  UNIQUE (profile_id, id),
  CHECK (status <> 'disconnected' OR purge_by IS NOT NULL)
);

CREATE TABLE connection_tokens (
  connection_id     bigint PRIMARY KEY REFERENCES connections ON DELETE CASCADE,
  access_token_enc  bytea NOT NULL,
  refresh_token_enc bytea,
  data_key_enc      bytea NOT NULL,
  key_version       smallint NOT NULL,
  access_expires_at timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- 3. Songs, albums and artists --------------------------------------------
-- A song is only an identity. Names and details stay on the platform rows.
CREATE TABLE songs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_albums (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  platform_id       text NOT NULL REFERENCES platforms,
  platform_album_id text NOT NULL,
  title             text NOT NULL,
  album_type        text,
  upc               text,
  release_date      text,
  total_tracks      integer,
  cover_url         text,
  platform_url      text,
  extra             jsonb NOT NULL DEFAULT '{}',
  fetched_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  UNIQUE (platform_id, platform_album_id)
);

CREATE TABLE platform_artists (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  platform_id        text NOT NULL REFERENCES platforms,
  platform_artist_id text NOT NULL,
  name               text NOT NULL,
  image_url          text,
  platform_url       text,
  extra              jsonb NOT NULL DEFAULT '{}',
  fetched_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  UNIQUE (platform_id, platform_artist_id)
);

CREATE TABLE platform_tracks (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  platform_id       text NOT NULL REFERENCES platforms,
  platform_track_id text NOT NULL,
  album_id          bigint REFERENCES platform_albums ON DELETE SET NULL,
  title             text NOT NULL,
  version           text,
  isrc              text,
  duration_ms       integer CHECK (duration_ms >= 0),
  is_explicit       boolean,
  disc_number       integer,
  track_number      integer,
  platform_url      text,
  extra             jsonb NOT NULL DEFAULT '{}',
  fetched_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  UNIQUE (platform_id, platform_track_id)
);
CREATE INDEX platform_tracks_isrc_idx ON platform_tracks (isrc);
CREATE INDEX platform_tracks_expires_idx ON platform_tracks (expires_at);

CREATE TABLE track_artists (
  track_id   bigint NOT NULL REFERENCES platform_tracks ON DELETE CASCADE,
  artist_id  bigint NOT NULL REFERENCES platform_artists ON DELETE CASCADE,
  position   smallint NOT NULL,
  PRIMARY KEY (track_id, position)
);

CREATE TABLE album_artists (
  album_id   bigint NOT NULL REFERENCES platform_albums ON DELETE CASCADE,
  artist_id  bigint NOT NULL REFERENCES platform_artists ON DELETE CASCADE,
  position   smallint NOT NULL,
  PRIMARY KEY (album_id, position)
);

CREATE TABLE song_links (
  track_id     bigint PRIMARY KEY REFERENCES platform_tracks ON DELETE CASCADE,
  song_id      bigint NOT NULL REFERENCES songs ON DELETE CASCADE,
  method       text NOT NULL CHECK (method IN ('isrc','title_artist_length')),
  confidence   numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  linked_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX song_links_song_idx ON song_links (song_id);

-- A match a person picked by hand. It wins over song_links for that profile.
-- An empty to_track_id means "leave this song out and do not ask again".
CREATE TABLE manual_matches (
  profile_id      bigint NOT NULL REFERENCES profiles ON DELETE CASCADE,
  from_track_id   bigint NOT NULL REFERENCES platform_tracks ON DELETE CASCADE,
  to_platform_id  text NOT NULL REFERENCES platforms,
  to_track_id     bigint REFERENCES platform_tracks ON DELETE CASCADE,
  chosen_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, from_track_id, to_platform_id)
);

-- 4. Playlists and their order --------------------------------------------
CREATE TABLE playlists (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id        bigint NOT NULL REFERENCES connections ON DELETE CASCADE,
  platform_playlist_id text NOT NULL,
  kind                 text NOT NULL DEFAULT 'playlist' CHECK (kind IN ('playlist','likes')),
  name                 text NOT NULL,
  description          text,
  owner_id             text,
  owner_name           text,
  visibility           text CHECK (visibility IN ('public','unlisted','private')),
  is_collaborative     boolean,
  is_shared            boolean NOT NULL DEFAULT false,  -- picked by its owner for other profiles to see and copy
  can_edit             boolean,
  cover_url            text,
  platform_url         text,
  platform_version     text,
  item_count           integer,
  platform_created_at  timestamptz,
  platform_updated_at  timestamptz,
  extra                jsonb NOT NULL DEFAULT '{}',
  fetched_at           timestamptz NOT NULL DEFAULT now(),
  expires_at           timestamptz NOT NULL,
  UNIQUE (connection_id, platform_playlist_id),
  UNIQUE (connection_id, id)
);
CREATE INDEX playlists_expires_idx ON playlists (expires_at);
-- Liked songs are stored as one special playlist per connection.
CREATE UNIQUE INDEX playlists_one_likes_idx ON playlists (connection_id) WHERE kind = 'likes';

-- A cover is part of a saved copy, so it goes when the copy expires or is deleted.
CREATE TABLE playlist_covers (
  playlist_id  bigint PRIMARY KEY REFERENCES playlists ON DELETE CASCADE,
  image        bytea NOT NULL CHECK (octet_length(image) <= 262144), -- a square JPEG
  hash         text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE playlist_items (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  playlist_id      bigint NOT NULL REFERENCES playlists ON DELETE CASCADE,
  position         integer NOT NULL CHECK (position >= 0),
  track_id         bigint REFERENCES platform_tracks ON DELETE SET NULL,
  kind             text NOT NULL DEFAULT 'track'
                   CHECK (kind IN ('track','video','episode','local_file','unavailable')),
  platform_item_id text,
  shown_title      text,
  shown_artist     text,
  added_at         timestamptz,
  added_by         text,
  note             text,
  -- deferrable, so songs can be reordered inside one transaction
  UNIQUE (playlist_id, position) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX playlist_items_track_idx ON playlist_items (track_id);

-- 5. Automatic syncs -------------------------------------------------------
CREATE TABLE sync_rules (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id         bigint NOT NULL REFERENCES profiles ON DELETE CASCADE,
  from_profile_id    bigint NOT NULL,       -- another profile only if it shares this playlist
  from_connection_id bigint NOT NULL,
  from_playlist_id   bigint NOT NULL,
  to_connection_id   bigint NOT NULL,
  to_playlist_id     bigint,                -- empty until the first run creates it
  to_kind            text NOT NULL DEFAULT 'playlist' CHECK (to_kind IN ('playlist','likes')),
  frequency          text NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  update_mode        text NOT NULL CHECK (update_mode IN ('add_new','match_order')),
  is_reversed        boolean NOT NULL DEFAULT false,
  remove_missing     boolean NOT NULL DEFAULT false,  -- also remove songs that left the source?
  copy_cover         boolean NOT NULL DEFAULT false,
  cover_hash         text,                  -- the cover it sent last
  time_zone          text NOT NULL DEFAULT 'UTC',
  is_enabled         boolean NOT NULL DEFAULT true,
  next_run_at        timestamptz NOT NULL,
  last_run_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (from_playlist_id, to_connection_id),
  CHECK (from_connection_id <> to_connection_id),
  CHECK (update_mode = 'match_order' OR NOT is_reversed),
  CHECK (to_kind = 'playlist' OR update_mode = 'add_new'),
  FOREIGN KEY (from_profile_id, from_connection_id) REFERENCES connections (profile_id, id) ON DELETE CASCADE,
  FOREIGN KEY (profile_id, to_connection_id)   REFERENCES connections (profile_id, id) ON DELETE CASCADE,
  FOREIGN KEY (from_connection_id, from_playlist_id) REFERENCES playlists (connection_id, id) ON DELETE CASCADE,
  FOREIGN KEY (to_connection_id, to_playlist_id) REFERENCES playlists (connection_id, id)
    ON DELETE SET NULL (to_playlist_id)
);
CREATE INDEX sync_rules_due_idx ON sync_rules (next_run_at) WHERE is_enabled;

-- 6. Transfer history (each sync run is also a transfer) --------------------
CREATE TABLE transfers (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id           bigint NOT NULL REFERENCES profiles ON DELETE CASCADE,
  from_profile_id      bigint REFERENCES profiles ON DELETE SET NULL,
  from_connection_id   bigint,
  to_connection_id     bigint,
  from_platform_id     text NOT NULL REFERENCES platforms,
  to_platform_id       text NOT NULL REFERENCES platforms,
  from_playlist_id     bigint REFERENCES playlists ON DELETE SET NULL,
  to_playlist_id       bigint REFERENCES playlists ON DELETE SET NULL,
  playlist_name        text,
  sync_rule_id         bigint REFERENCES sync_rules ON DELETE SET NULL,
  update_mode          text NOT NULL DEFAULT 'new_playlist'
                       CHECK (update_mode IN ('new_playlist','add_new','match_order')),
  is_reversed          boolean NOT NULL DEFAULT false,
  remove_missing       boolean NOT NULL DEFAULT false,
  to_kind              text NOT NULL DEFAULT 'playlist' CHECK (to_kind IN ('playlist','likes')),
  selected_only        boolean NOT NULL DEFAULT false,
  copy_cover           boolean NOT NULL DEFAULT false,
  cover_status         text CHECK (cover_status IN ('copied', 'unchanged', 'failed')),
  cover_error          text,
  status               text NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued','running','waiting_for_quota','done_with_errors',
                                         'done','failed','cancelled')),
  resume_after         timestamptz,
  error                text,
  details_expire_at    timestamptz NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  finished_at          timestamptz,
  CHECK (from_connection_id <> to_connection_id),
  CHECK (status <> 'waiting_for_quota' OR resume_after IS NOT NULL),
  CHECK (to_kind = 'playlist' OR (update_mode = 'add_new' AND NOT is_reversed)),
  -- the destination always belongs to the profile that runs the transfer
  FOREIGN KEY (from_profile_id, from_connection_id) REFERENCES connections (profile_id, id)
    ON DELETE SET NULL (from_connection_id),
  FOREIGN KEY (profile_id, to_connection_id) REFERENCES connections (profile_id, id)
    ON DELETE SET NULL (to_connection_id)
);
CREATE INDEX transfers_profile_idx ON transfers (profile_id, created_at DESC);
-- A sync cannot start again while its last run is still working.
CREATE UNIQUE INDEX transfers_one_active_sync_idx ON transfers (sync_rule_id)
  WHERE status IN ('queued','running','waiting_for_quota');

CREATE TABLE transfer_items (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id    bigint NOT NULL REFERENCES transfers ON DELETE CASCADE,
  from_position  integer NOT NULL CHECK (from_position >= 0),  -- place in the source
  position       integer NOT NULL CHECK (position >= 0),       -- order of sending
  from_track_id  bigint REFERENCES platform_tracks ON DELETE SET NULL,
  to_track_id    bigint REFERENCES platform_tracks ON DELETE SET NULL,
  shown_title    text,
  shown_artist   text,
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','matched','added','no_match','skipped','failed')),
  reason         text CHECK (reason IN ('not_in_catalog','not_in_market','low_confidence',
                                        'local_file','not_a_song','unavailable_at_source',
                                        'platform_error','person_skipped')),
  method         text CHECK (method IN ('isrc','title_artist_length','person')),
  confidence     numeric(4,3) CHECK (confidence BETWEEN 0 AND 1),
  attempts       smallint NOT NULL DEFAULT 0,
  fixed_at       timestamptz,               -- when a person fixed a song that was not found
  UNIQUE (transfer_id, position),
  CHECK (status NOT IN ('no_match','skipped','failed') OR reason IS NOT NULL)
);

-- Songs waiting to be fixed. They can be fixed at once, without waiting for the next sync.
CREATE INDEX transfer_items_to_fix_idx ON transfer_items (transfer_id)
  WHERE status IN ('no_match','failed');

CREATE TABLE match_candidates (
  transfer_item_id bigint NOT NULL REFERENCES transfer_items ON DELETE CASCADE,
  track_id         bigint NOT NULL REFERENCES platform_tracks ON DELETE CASCADE,
  rank             smallint NOT NULL,
  score            numeric(4,3) CHECK (score BETWEEN 0 AND 1),
  found_by         text NOT NULL DEFAULT 'app' CHECK (found_by IN ('app','person_search')),
  PRIMARY KEY (transfer_item_id, track_id)
);

CREATE VIEW transfer_summary AS
SELECT t.id AS transfer_id,
       count(i.id)                                       AS total,
       count(i.id) FILTER (WHERE i.status = 'added')     AS added,
       count(i.id) FILTER (WHERE i.status = 'no_match')  AS no_match,
       count(i.id) FILTER (WHERE i.status = 'skipped')   AS skipped,
       count(i.id) FILTER (WHERE i.status = 'failed')    AS failed
FROM transfers t LEFT JOIN transfer_items i ON i.transfer_id = t.id
GROUP BY t.id;

-- 7. Sharing between profiles ---------------------------------------------
-- A profile can copy another profile's playlist only while its owner shares it.
CREATE FUNCTION check_source_is_shared() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.from_profile_id IS DISTINCT FROM NEW.profile_id AND NOT EXISTS (
    SELECT 1 FROM playlists p JOIN connections c ON c.id = p.connection_id
    WHERE p.id = NEW.from_playlist_id AND c.profile_id = NEW.from_profile_id AND p.is_shared
  ) THEN
    RAISE EXCEPTION 'That playlist is not shared with other profiles';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER transfers_source_shared BEFORE INSERT ON transfers
  FOR EACH ROW EXECUTE FUNCTION check_source_is_shared();
CREATE TRIGGER sync_rules_source_shared
  BEFORE INSERT OR UPDATE OF from_profile_id, profile_id, from_playlist_id, is_enabled ON sync_rules
  FOR EACH ROW WHEN (NEW.is_enabled) EXECUTE FUNCTION check_source_is_shared();

-- When an owner stops sharing a playlist, other profiles' syncs of it are paused.
CREATE FUNCTION pause_shared_syncs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE sync_rules SET is_enabled = false
  WHERE from_playlist_id = NEW.id AND from_profile_id <> profile_id;
  RETURN NULL;
END $$;
CREATE TRIGGER playlists_sharing_off AFTER UPDATE OF is_shared ON playlists
  FOR EACH ROW WHEN (OLD.is_shared AND NOT NEW.is_shared)
  EXECUTE FUNCTION pause_shared_syncs();
