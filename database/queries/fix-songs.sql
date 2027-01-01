-- Fixing songs: choose the closest match, pick one from a search, or leave the song out.
-- Choices are remembered, so later transfers and syncs do not ask again.

-- name: list_songs_to_fix
-- $1 profile. For a sync, a song shows once, from the latest run that tried it.
SELECT i.id AS item_id, t.id AS transfer_id, t.playlist_name, t.to_platform_id,
       i.shown_title AS title, i.shown_artist AS artist, i.status, i.reason,
       (SELECT count(*) FROM match_candidates mc WHERE mc.transfer_item_id = i.id) AS suggestions
FROM transfer_items i
JOIN transfers t ON t.id = i.transfer_id
WHERE t.profile_id = $1::bigint AND i.status IN ('no_match', 'failed')
  AND NOT EXISTS (
    SELECT 1 FROM transfer_items i2 JOIN transfers t2 ON t2.id = i2.transfer_id
    WHERE t2.sync_rule_id = t.sync_rule_id AND i2.from_track_id = i.from_track_id AND t2.id > t.id)
ORDER BY t.created_at DESC, i.position;

-- name: list_suggestions
-- $1 transfer item. The closest match comes first.
SELECT mc.track_id, x.title, x.version, ar.names AS artists, al.title AS album, al.cover_url,
       x.duration_ms, x.platform_url, mc.score, mc.found_by
FROM match_candidates mc
JOIN platform_tracks x ON x.id = mc.track_id
LEFT JOIN platform_albums al ON al.id = x.album_id
LEFT JOIN LATERAL (
  SELECT string_agg(a.name, ', ' ORDER BY ta.position) AS names
  FROM track_artists ta JOIN platform_artists a ON a.id = ta.artist_id
  WHERE ta.track_id = x.id
) ar ON true
WHERE mc.transfer_item_id = $1::bigint
ORDER BY mc.rank;

-- name: save_suggestion
-- $1 transfer item, $2 track, $3 rank (1 is closest), $4 score from 0 to 1,
-- $5 'app' or 'person_search'
INSERT INTO match_candidates (transfer_item_id, track_id, rank, score, found_by)
VALUES ($1::bigint, $2::bigint, $3::smallint, $4::numeric, $5::text)
ON CONFLICT (transfer_item_id, track_id) DO UPDATE
SET rank = EXCLUDED.rank, score = EXCLUDED.score;

-- name: choose_song
-- $1 transfer item, $2 chosen track, $3 profile. Run reopen_transfer next to send it right away.
WITH picked AS (
  UPDATE transfer_items i
  SET status = 'matched', to_track_id = x.id, reason = NULL, method = 'person', confidence = 1,
      fixed_at = now()
  FROM transfers t, platform_tracks x
  WHERE t.id = i.transfer_id AND i.id = $1::bigint AND t.profile_id = $3::bigint
    AND i.status IN ('no_match', 'failed') AND x.id = $2::bigint
    AND x.platform_id = t.to_platform_id
  RETURNING i.id, i.transfer_id, i.from_track_id, t.profile_id, t.to_platform_id, x.id AS to_track_id
), remembered AS (
  INSERT INTO manual_matches (profile_id, from_track_id, to_platform_id, to_track_id)
  SELECT profile_id, from_track_id, to_platform_id, to_track_id FROM picked
  WHERE from_track_id IS NOT NULL
  ON CONFLICT (profile_id, from_track_id, to_platform_id) DO UPDATE
  SET to_track_id = EXCLUDED.to_track_id, chosen_at = now()
)
SELECT id AS item_id, transfer_id FROM picked;

-- name: leave_song_out
-- $1 transfer item, $2 profile. The app will not ask about this song again.
WITH picked AS (
  UPDATE transfer_items i SET status = 'skipped', reason = 'person_skipped', to_track_id = NULL
  FROM transfers t
  WHERE t.id = i.transfer_id AND i.id = $1::bigint AND t.profile_id = $2::bigint
    AND i.status IN ('no_match', 'failed')
  RETURNING i.id, i.transfer_id, i.from_track_id, t.profile_id, t.to_platform_id
), remembered AS (
  INSERT INTO manual_matches (profile_id, from_track_id, to_platform_id, to_track_id)
  SELECT profile_id, from_track_id, to_platform_id, NULL FROM picked
  WHERE from_track_id IS NOT NULL
  ON CONFLICT (profile_id, from_track_id, to_platform_id) DO UPDATE
  SET to_track_id = NULL, chosen_at = now()
)
SELECT id AS item_id, transfer_id FROM picked;

-- name: reopen_transfer
-- $1 transfer. Sends the fixed songs now, without waiting for the next sync.
-- No row back means the same sync is already running, or the account was disconnected.
UPDATE transfers t SET status = 'queued', finished_at = NULL
WHERE t.id = $1::bigint AND t.status IN ('done', 'done_with_errors')
  AND t.to_connection_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM transfers a
                  WHERE a.sync_rule_id = t.sync_rule_id
                    AND a.status IN ('queued', 'running', 'waiting_for_quota'))
RETURNING t.id;
