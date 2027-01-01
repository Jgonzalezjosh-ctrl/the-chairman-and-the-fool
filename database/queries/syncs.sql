-- Automatic syncs: daily, weekly or monthly. They run only while the app is open.

-- name: list_syncs
-- $1 profile
SELECT r.id, p.name AS playlist, p.kind AS from_kind, cf.platform_id AS from_platform, ct.platform_id AS to_platform,
       r.to_kind, r.frequency, r.update_mode, r.is_reversed, r.remove_missing, r.copy_cover, r.is_enabled,
       r.next_run_at, r.last_run_at, ct.scopes AS to_scopes,
       (SELECT t.status FROM transfers t WHERE t.sync_rule_id = r.id ORDER BY t.id DESC LIMIT 1)
         AS last_status
FROM sync_rules r
JOIN playlists p ON p.id = r.from_playlist_id
JOIN connections cf ON cf.id = r.from_connection_id
JOIN connections ct ON ct.id = r.to_connection_id
WHERE r.profile_id = $1::bigint
ORDER BY lower(p.name), r.id;

-- name: create_sync
-- $1 profile, $2 playlist to follow, $3 destination connection, $4 existing destination playlist
-- or empty, $5 'playlist' or 'likes', $6 daily, weekly or monthly, $7 add_new or match_order,
-- $8 inverted (only with match_order), $9 also remove songs, $10 time zone, $11 first run,
-- $12 also copy the cover
INSERT INTO sync_rules (profile_id, from_profile_id, from_connection_id, from_playlist_id,
                        to_connection_id, to_playlist_id, to_kind, frequency, update_mode,
                        is_reversed, remove_missing, time_zone, next_run_at, copy_cover)
SELECT $1::bigint, c.profile_id, c.id, p.id, $3::bigint, $4::bigint, $5::text, $6::text, $7::text,
       $8::boolean, $9::boolean, $10::text, $11::timestamptz, $12::boolean
FROM playlists p JOIN connections c ON c.id = p.connection_id
WHERE p.id = $2::bigint
RETURNING id;

-- name: change_sync
-- $1 sync, $2 profile, $3 frequency, $4 update mode, $5 inverted, $6 also remove songs,
-- $7 also copy the cover
UPDATE sync_rules
SET frequency = $3::text, update_mode = $4::text, is_reversed = $5::boolean,
    remove_missing = $6::boolean, copy_cover = $7::boolean
WHERE id = $1::bigint AND profile_id = $2::bigint;

-- name: pause_or_resume_sync
-- $1 sync, $2 profile, $3 true to run, false to pause
UPDATE sync_rules SET is_enabled = $3::boolean WHERE id = $1::bigint AND profile_id = $2::bigint;

-- name: delete_sync
-- $1 sync, $2 profile. Its past transfers stay in the history.
DELETE FROM sync_rules WHERE id = $1::bigint AND profile_id = $2::bigint;

-- name: syncs_due_now
-- Leaves out syncs that are still running and accounts that need a new sign-in.
SELECT r.id, r.profile_id
FROM sync_rules r
JOIN connections cf ON cf.id = r.from_connection_id AND cf.status = 'active'
JOIN connections ct ON ct.id = r.to_connection_id AND ct.status = 'active'
WHERE r.is_enabled AND r.next_run_at <= now()
  AND NOT EXISTS (SELECT 1 FROM transfers t WHERE t.sync_rule_id = r.id
                  AND t.status IN ('queued', 'running', 'waiting_for_quota'))
ORDER BY r.next_run_at;

-- Running a sync: first refresh the saved copy of both playlists (save-music.sql). Then run
-- start_sync_run, schedule_next_run and add_transfer_songs (transfers.sql) in ONE transaction.

-- name: start_sync_run
-- $1 sync. Creates the transfer for this run.
INSERT INTO transfers (profile_id, from_profile_id, from_connection_id, to_connection_id,
                       from_platform_id, to_platform_id, from_playlist_id, to_playlist_id,
                       playlist_name, sync_rule_id, update_mode, is_reversed, remove_missing,
                       to_kind, copy_cover, details_expire_at)
SELECT r.profile_id, r.from_profile_id, cf.id, ct.id, cf.platform_id, ct.platform_id, p.id,
       CASE WHEN r.to_kind = 'likes'
            THEN (SELECT l.id FROM playlists l WHERE l.connection_id = ct.id AND l.kind = 'likes')
            ELSE r.to_playlist_id END,
       p.name, r.id, r.update_mode, r.is_reversed, r.remove_missing, r.to_kind, r.copy_cover, p.expires_at
FROM sync_rules r
JOIN connections cf ON cf.id = r.from_connection_id AND cf.status = 'active'
JOIN connections ct ON ct.id = r.to_connection_id AND ct.status = 'active'
JOIN playlists p ON p.id = r.from_playlist_id
WHERE r.id = $1::bigint AND r.is_enabled
RETURNING id;

-- name: schedule_next_run
-- $1 sync. Keeps the same local time. Runs missed while the PC was off count as one.
-- A monthly sync set for the 29th to 31st moves to an earlier day after a shorter month.
UPDATE sync_rules r
SET last_run_at = now(), next_run_at = (
  SELECT n.at FROM generate_series(0, 4000) AS k
  CROSS JOIN LATERAL (
    SELECT ((r.next_run_at AT TIME ZONE r.time_zone)
            + k * CASE r.frequency WHEN 'daily' THEN interval '1 day'
                                   WHEN 'weekly' THEN interval '7 days'
                                   ELSE interval '1 month' END) AT TIME ZONE r.time_zone AS at
  ) n
  WHERE n.at > now()
  ORDER BY k LIMIT 1)
WHERE r.id = $1::bigint
RETURNING next_run_at;

-- name: set_sync_destination
-- $1 sync, $2 the playlist its first run created
UPDATE sync_rules SET to_playlist_id = $2::bigint, cover_hash = NULL WHERE id = $1::bigint;

-- name: songs_to_remove
-- $1 transfer of a sync. Songs this sync added before that have left the original.
-- Songs the person added to the copy by hand are never listed.
SELECT d.id AS item_id, d.platform_item_id, d.position, d.track_id
FROM transfers t
JOIN playlist_items d ON d.playlist_id = t.to_playlist_id
WHERE t.id = $1::bigint AND t.remove_missing
  AND EXISTS (
    SELECT 1 FROM transfer_items i JOIN transfers old ON old.id = i.transfer_id
    WHERE old.sync_rule_id = t.sync_rule_id AND i.status = 'added' AND i.to_track_id = d.track_id)
  AND NOT EXISTS (
    SELECT 1 FROM playlist_items s
    WHERE s.playlist_id = t.from_playlist_id
      AND (EXISTS (SELECT 1 FROM transfer_items i JOIN transfers old ON old.id = i.transfer_id
                   WHERE old.sync_rule_id = t.sync_rule_id AND i.from_track_id = s.track_id
                     AND i.to_track_id = d.track_id)
           OR EXISTS (SELECT 1 FROM song_links a JOIN song_links b ON b.song_id = a.song_id
                      WHERE a.track_id = s.track_id AND b.track_id = d.track_id)))
ORDER BY d.position DESC;
