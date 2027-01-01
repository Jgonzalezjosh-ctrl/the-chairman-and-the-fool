-- App: queries the app's code needs on top of the other files, such as saving many songs at once.

-- name: get_connection
-- $1 connection
SELECT id, profile_id, platform_id, status, scopes, sign_in_again_by FROM connections WHERE id = $1::bigint;

-- name: get_active_connection
-- $1 profile, $2 platform
SELECT id, profile_id, platform_id, scopes FROM connections
WHERE profile_id = $1::bigint AND platform_id = $2::text AND status = 'active';

-- name: any_active_connection
-- $1 platform. For looking up songs, which does not depend on whose account it is.
SELECT id FROM connections WHERE platform_id = $1::text AND status = 'active' ORDER BY id LIMIT 1;

-- name: save_albums_bulk
-- $1 platform, $2 a JSON list. Each entry appears once.
INSERT INTO platform_albums (platform_id, platform_album_id, title, album_type, upc, release_date,
                             total_tracks, cover_url, platform_url, expires_at)
SELECT pl.id, a.id, a.title, a.type, a.upc, a."releaseDate", a."totalTracks", a."coverUrl", a.url,
       now() + make_interval(days => pl.refresh_days)
FROM platforms pl, jsonb_to_recordset($2::jsonb) AS a(id text, title text, type text, upc text,
     "releaseDate" text, "totalTracks" integer, "coverUrl" text, url text)
WHERE pl.id = $1::text
ON CONFLICT (platform_id, platform_album_id) DO UPDATE
SET title = EXCLUDED.title, album_type = EXCLUDED.album_type,
    upc = coalesce(EXCLUDED.upc, platform_albums.upc), release_date = EXCLUDED.release_date,
    total_tracks = EXCLUDED.total_tracks, cover_url = EXCLUDED.cover_url,
    platform_url = EXCLUDED.platform_url, fetched_at = now(), expires_at = EXCLUDED.expires_at
RETURNING id, platform_album_id AS key;

-- name: save_artists_bulk
-- $1 platform, $2 a JSON list. Each entry appears once.
INSERT INTO platform_artists (platform_id, platform_artist_id, name, platform_url, expires_at)
SELECT pl.id, a.id, a.name, a.url, now() + make_interval(days => pl.refresh_days)
FROM platforms pl, jsonb_to_recordset($2::jsonb) AS a(id text, name text, url text)
WHERE pl.id = $1::text
ON CONFLICT (platform_id, platform_artist_id) DO UPDATE
SET name = EXCLUDED.name, platform_url = EXCLUDED.platform_url, fetched_at = now(),
    expires_at = EXCLUDED.expires_at
RETURNING id, platform_artist_id AS key;

-- name: save_tracks_bulk
-- $1 platform, $2 a JSON list. Each entry appears once. album_id is our own album id.
INSERT INTO platform_tracks (platform_id, platform_track_id, album_id, title, version, isrc,
                             duration_ms, is_explicit, disc_number, track_number, platform_url,
                             extra, expires_at)
SELECT pl.id, t.id, t.album_id, t.title, t.version, t.isrc, t."durationMs", t.explicit, t.disc,
       t.number, t.url, coalesce(t.extra, '{}'), now() + make_interval(days => pl.refresh_days)
FROM platforms pl, jsonb_to_recordset($2::jsonb) AS t(id text, album_id bigint, title text,
     version text, isrc text, "durationMs" integer, explicit boolean, disc integer, number integer,
     url text, extra jsonb)
WHERE pl.id = $1::text
ON CONFLICT (platform_id, platform_track_id) DO UPDATE
SET album_id = EXCLUDED.album_id, title = EXCLUDED.title, version = EXCLUDED.version,
    isrc = EXCLUDED.isrc, duration_ms = EXCLUDED.duration_ms, is_explicit = EXCLUDED.is_explicit,
    disc_number = EXCLUDED.disc_number, track_number = EXCLUDED.track_number,
    platform_url = EXCLUDED.platform_url, extra = EXCLUDED.extra, fetched_at = now(),
    expires_at = EXCLUDED.expires_at
RETURNING id, platform_track_id AS key;

-- name: replace_track_artists
-- $1 a JSON list of {track_id, artist_id, position}. Run clear_track_artists first.
INSERT INTO track_artists (track_id, artist_id, position)
SELECT track_id, artist_id, position
FROM jsonb_to_recordset($1::jsonb) AS x(track_id bigint, artist_id bigint, position smallint)
ON CONFLICT (track_id, position) DO UPDATE SET artist_id = EXCLUDED.artist_id;

-- name: clear_track_artists
-- $1 track ids
DELETE FROM track_artists WHERE track_id = ANY ($1::bigint[]);

-- name: replace_album_artists
-- $1 a JSON list of {album_id, artist_id, position}. Run clear_album_artists first.
INSERT INTO album_artists (album_id, artist_id, position)
SELECT album_id, artist_id, position
FROM jsonb_to_recordset($1::jsonb) AS x(album_id bigint, artist_id bigint, position smallint)
ON CONFLICT (album_id, position) DO UPDATE SET artist_id = EXCLUDED.artist_id;

-- name: clear_album_artists
-- $1 album ids
DELETE FROM album_artists WHERE album_id = ANY ($1::bigint[]);

-- name: get_playlist
-- $1 playlist, $2 profile that is looking. No row if it is neither theirs nor shared.
SELECT p.id, p.connection_id, p.platform_playlist_id, p.kind, p.name, p.description, p.cover_url,
       (SELECT hash FROM playlist_covers WHERE playlist_id = p.id) AS cover_hash,
       p.platform_url, p.is_shared, p.can_edit, p.fetched_at, p.expires_at, c.platform_id,
       pl.name AS platform, c.status AS connection_status, c.profile_id AS owner_profile_id,
       o.name AS profile_name, c.profile_id = $2::bigint AS is_mine,
       (SELECT count(*) FROM sync_rules r WHERE p.id IN (r.from_playlist_id, r.to_playlist_id)) AS syncs
FROM playlists p
JOIN connections c ON c.id = p.connection_id
JOIN platforms pl ON pl.id = c.platform_id
JOIN profiles o ON o.id = c.profile_id
WHERE p.id = $1::bigint AND (c.profile_id = $2::bigint OR p.is_shared);

-- name: saved_playlists_of_connection
-- $1 connection
SELECT id, platform_playlist_id, kind, can_edit, name FROM playlists WHERE connection_id = $1::bigint;

-- name: get_saved_playlist
-- $1 playlist. For the app's own work, where no profile is looking.
SELECT p.id, p.connection_id, p.platform_playlist_id, p.kind, c.platform_id
FROM playlists p JOIN connections c ON c.id = p.connection_id WHERE p.id = $1::bigint;

-- name: delete_saved_playlist
-- $1 playlist, $2 profile (must be the owner). Only the saved copy, never the one on the platform.
DELETE FROM playlists p USING connections c
WHERE c.id = p.connection_id AND p.id = $1::bigint AND c.profile_id = $2::bigint
RETURNING p.id;

-- name: count_playlist_items
-- $1 playlist, $2 item ids. Tells if a selection still matches the saved copy.
SELECT count(*) AS found FROM playlist_items WHERE playlist_id = $1::bigint AND id = ANY ($2::bigint[]);

-- name: requeue_interrupted_transfers
-- When the app starts: transfers that were running when it was closed continue.
UPDATE transfers SET status = 'queued' WHERE status = 'running';

-- name: get_transfer
-- $1 transfer
SELECT t.id, t.profile_id, t.from_platform_id, t.to_platform_id, t.to_connection_id,
       t.from_playlist_id, t.to_playlist_id, t.playlist_name, t.sync_rule_id, t.update_mode,
       t.is_reversed, t.remove_missing, t.to_kind, t.copy_cover, t.cover_status, t.cover_error, t.status, t.error, t.resume_after, t.created_at,
       t.finished_at, d.platform_playlist_id AS to_platform_playlist_id, d.name AS to_name,
       d.platform_url AS to_url
FROM transfers t LEFT JOIN playlists d ON d.id = t.to_playlist_id
WHERE t.id = $1::bigint;

-- name: transfer_counts
-- $1 transfer
SELECT total, added, no_match, skipped, failed FROM transfer_summary WHERE transfer_id = $1::bigint;

-- name: run_transfer
-- $1 transfer. No row back means it was cancelled or finished meanwhile.
UPDATE transfers SET status = 'running', resume_after = NULL, error = NULL
WHERE id = $1::bigint AND status IN ('queued', 'waiting_for_quota')
RETURNING id;

-- name: pause_transfer
-- $1 transfer, $2 when it may continue, $3 why, in words a person can read
UPDATE transfers SET status = 'waiting_for_quota', resume_after = $2::timestamptz, error = $3::text
WHERE id = $1::bigint AND status = 'running';

-- name: resume_paused_transfers
-- $1 connection. After signing in again, its transfers continue at once.
UPDATE transfers SET resume_after = now()
WHERE to_connection_id = $1::bigint AND status = 'waiting_for_quota';

-- name: cancel_transfer
-- $1 transfer, $2 profile
UPDATE transfers SET status = 'cancelled', resume_after = NULL, finished_at = now()
WHERE id = $1::bigint AND profile_id = $2::bigint AND status IN ('queued', 'running', 'waiting_for_quota')
RETURNING id;

-- name: next_work_at
-- When the next sync or paused transfer is due. Lets the app leave the database asleep until then.
SELECT min(at) AS at FROM (
  SELECT min(r.next_run_at) AS at
  FROM sync_rules r
  JOIN connections cf ON cf.id = r.from_connection_id AND cf.status = 'active'
  JOIN connections ct ON ct.id = r.to_connection_id AND ct.status = 'active'
  WHERE r.is_enabled
    AND NOT EXISTS (SELECT 1 FROM transfers t WHERE t.sync_rule_id = r.id
                    AND t.status IN ('queued', 'running', 'waiting_for_quota'))
  UNION ALL
  SELECT min(CASE WHEN status = 'queued' THEN now() ELSE resume_after END)
  FROM transfers WHERE status IN ('queued', 'waiting_for_quota')
) x;

-- name: next_songs_to_match
-- $1 transfer, $2 how many
SELECT id, position, status, from_track_id FROM transfer_items
WHERE transfer_id = $1::bigint AND status = 'pending'
ORDER BY position LIMIT $2::integer;

-- name: next_songs_to_like
-- $1 transfer, $2 how many. Likes show the newest first, so the last song is sent first.
SELECT id, position, status, from_track_id, to_track_id FROM transfer_items
WHERE transfer_id = $1::bigint AND status IN ('pending', 'matched')
ORDER BY position DESC LIMIT $2::integer;

-- name: song_to_match
-- $1 track
SELECT t.id, t.platform_id, t.title, t.isrc, t.duration_ms, t.extra,
       coalesce((SELECT array_agg(a.name ORDER BY ta.position)
                 FROM track_artists ta JOIN platform_artists a ON a.id = ta.artist_id
                 WHERE ta.track_id = t.id), '{}') AS artists
FROM platform_tracks t WHERE t.id = $1::bigint;

-- name: recent_miss
-- $1 transfer item. The same song not found in the last 14 days, so that automatic syncs do not
-- spend the daily searches on it again.
SELECT old.id, old.reason
FROM transfer_items i
JOIN transfers t ON t.id = i.transfer_id
JOIN transfer_items old ON old.from_track_id = i.from_track_id AND old.id <> i.id
JOIN transfers ot ON ot.id = old.transfer_id
WHERE i.id = $1::bigint AND t.sync_rule_id IS NOT NULL AND ot.sync_rule_id = t.sync_rule_id
  AND old.status = 'no_match' AND old.attempts > 0 AND ot.created_at > now() - interval '14 days'
ORDER BY ot.id DESC LIMIT 1;

-- name: repeat_miss
-- $1 transfer item, $2 the older item. Does not count as an attempt, so a new search comes in time.
UPDATE transfer_items i SET status = 'no_match', reason = old.reason
FROM transfer_items old WHERE i.id = $1::bigint AND old.id = $2::bigint;

-- name: copy_suggestions
-- $1 transfer item, $2 the older item
INSERT INTO match_candidates (transfer_item_id, track_id, rank, score, found_by)
SELECT $1::bigint, track_id, rank, score, found_by FROM match_candidates WHERE transfer_item_id = $2::bigint
ON CONFLICT DO NOTHING;

-- name: matched_platform_ids
-- $1 transfer. Every song that is in the copy or about to be, in sending order.
SELECT i.id, i.position, i.status, i.to_track_id, x.platform_track_id
FROM transfer_items i JOIN platform_tracks x ON x.id = i.to_track_id
WHERE i.transfer_id = $1::bigint AND i.status IN ('matched', 'added')
ORDER BY i.position;

-- name: mark_added
-- $1 transfer item ids
UPDATE transfer_items SET status = 'added', reason = NULL WHERE id = ANY ($1::bigint[]);

-- name: platform_ids_of_tracks
-- $1 track ids
SELECT id, platform_track_id FROM platform_tracks WHERE id = ANY ($1::bigint[]);

-- name: get_item_to_fix
-- $1 transfer item, $2 profile
SELECT i.id, i.shown_title AS title, i.shown_artist AS artist, i.status, i.reason, t.id AS transfer_id,
       t.to_platform_id, t.to_connection_id, t.playlist_name, s.duration_ms, s.platform_url,
       al.cover_url
FROM transfer_items i
JOIN transfers t ON t.id = i.transfer_id
LEFT JOIN platform_tracks s ON s.id = i.from_track_id
LEFT JOIN platform_albums al ON al.id = s.album_id
WHERE i.id = $1::bigint AND t.profile_id = $2::bigint AND i.status IN ('no_match', 'failed');

-- name: clear_person_search
-- $1 transfer item. A new search replaces the results of the last one.
WITH cleared AS (
  DELETE FROM match_candidates WHERE transfer_item_id = $1::bigint AND found_by = 'person_search'
)
-- The app's own suggestions move below what the person is about to find.
UPDATE match_candidates SET rank = 100 + rank % 100
WHERE transfer_item_id = $1::bigint AND found_by = 'app';

-- name: retry_failed_songs
-- $1 transfer, $2 profile. For songs the platform refused.
UPDATE transfer_items i SET status = 'pending', reason = NULL
FROM transfers t
WHERE t.id = i.transfer_id AND t.id = $1::bigint AND t.profile_id = $2::bigint AND i.status = 'failed'
RETURNING i.id;

-- name: get_sync
-- $1 sync
SELECT r.id, r.profile_id, r.from_connection_id, r.from_playlist_id, r.to_connection_id,
       r.to_playlist_id, r.to_kind, r.update_mode
FROM sync_rules r WHERE r.id = $1::bigint;

-- name: run_sync_now
-- $1 sync, $2 profile
UPDATE sync_rules SET next_run_at = now()
WHERE id = $1::bigint AND profile_id = $2::bigint AND is_enabled RETURNING id;

-- name: take_lease
-- $1 this running copy of the app. A row back means it may work for the next 90 seconds.
INSERT INTO app_worker (id, holder, held_until) VALUES (1, $1::text, now() + interval '90 seconds')
ON CONFLICT (id) DO UPDATE SET holder = EXCLUDED.holder, held_until = EXCLUDED.held_until
WHERE app_worker.holder = EXCLUDED.holder OR app_worker.held_until < now()
RETURNING id;

-- name: release_lease
-- $1 this running copy of the app
UPDATE app_worker SET held_until = now() WHERE holder = $1::text;

-- name: list_left_out
-- $1 profile. Songs the person left out, each once, from the latest transfer that skipped it.
SELECT * FROM (
  SELECT DISTINCT ON (coalesce(i.from_track_id, -i.id), t.to_platform_id)
         i.id AS item_id, i.shown_title AS title, i.shown_artist AS artist, t.playlist_name,
         t.to_platform_id, t.created_at
  FROM transfer_items i
  JOIN transfers t ON t.id = i.transfer_id
  LEFT JOIN manual_matches m ON m.profile_id = t.profile_id AND m.from_track_id = i.from_track_id
                            AND m.to_platform_id = t.to_platform_id
  WHERE t.profile_id = $1::bigint AND i.status = 'skipped' AND i.reason = 'person_skipped'
    AND i.shown_title IS NOT NULL AND t.to_connection_id IS NOT NULL
    AND t.status NOT IN ('failed', 'cancelled')
    AND (i.from_track_id IS NULL OR (m.from_track_id IS NOT NULL AND m.to_track_id IS NULL))
  ORDER BY coalesce(i.from_track_id, -i.id), t.to_platform_id, t.id DESC
) latest
ORDER BY created_at DESC, item_id;

-- name: retry_skipped_song
-- $1 transfer item, $2 profile. Puts a skipped song back with the songs to fix, and forgets that
-- it was left out. Not for an older run of a sync, because that would bring back its old order.
WITH back AS (
  UPDATE transfer_items i
  SET status = 'no_match',
      reason = CASE WHEN i.reason <> 'person_skipped' THEN i.reason
                    WHEN EXISTS (SELECT 1 FROM match_candidates mc WHERE mc.transfer_item_id = i.id)
                      THEN 'low_confidence' ELSE 'not_in_catalog' END
  FROM transfers t
  WHERE t.id = i.transfer_id AND i.id = $1::bigint AND t.profile_id = $2::bigint
    AND i.status = 'skipped' AND t.to_connection_id IS NOT NULL
    AND t.status NOT IN ('failed', 'cancelled')
    AND NOT EXISTS (SELECT 1 FROM transfers later
                    WHERE later.sync_rule_id = t.sync_rule_id AND later.id > t.id)
  RETURNING i.id, i.transfer_id, i.from_track_id, t.profile_id, t.to_platform_id
), forgotten AS (
  DELETE FROM manual_matches m USING back b
  WHERE m.profile_id = b.profile_id AND m.from_track_id = b.from_track_id
    AND m.to_platform_id = b.to_platform_id AND m.to_track_id IS NULL
), marked AS (
  UPDATE transfers t SET status = 'done_with_errors' FROM back b
  WHERE t.id = b.transfer_id AND t.status = 'done'
)
SELECT id FROM back;

-- name: check_tables
-- Fails when schema.sql was never run in this database.
SELECT 1 FROM profiles LIMIT 1;
