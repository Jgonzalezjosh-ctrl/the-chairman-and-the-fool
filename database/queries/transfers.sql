-- Transfers: start one, match its songs, follow it, and finish it.

-- name: start_transfer
-- $1 profile, $2 playlist to copy, $3 destination connection, $4 existing destination playlist
-- or empty for a new one, $5 update mode (new_playlist, add_new or match_order), $6 inverted,
-- $7 remove songs missing from the original, $8 'playlist' or 'likes', $9 only selected songs,
-- $10 also copy the cover
-- The database refuses a playlist of another profile that is not shared.
INSERT INTO transfers (profile_id, from_profile_id, from_connection_id, to_connection_id,
                       from_platform_id, to_platform_id, from_playlist_id, to_playlist_id,
                       playlist_name, update_mode, is_reversed, remove_missing, to_kind,
                       selected_only, copy_cover, details_expire_at)
SELECT $1::bigint, cf.profile_id, cf.id, ct.id, cf.platform_id, ct.platform_id, p.id, $4::bigint,
       p.name, $5::text, $6::boolean, $7::boolean, $8::text, $9::boolean, $10::boolean, p.expires_at
FROM playlists p
JOIN connections cf ON cf.id = p.connection_id
JOIN connections ct ON ct.id = $3::bigint AND ct.status = 'active'
WHERE p.id = $2::bigint
RETURNING id;

-- name: add_transfer_songs
-- $1 transfer, $2 the playlist item ids the person selected, or empty for all.
-- Also applies the inverted order. In add_new mode, songs already at the destination are left out.
INSERT INTO transfer_items (transfer_id, from_position, position, from_track_id, shown_title,
                            shown_artist, status, reason)
SELECT t.id, i.position,
       row_number() OVER (ORDER BY CASE WHEN t.is_reversed THEN -i.position ELSE i.position END) - 1,
       i.track_id, coalesce(tr.title, i.shown_title), coalesce(ar.names, i.shown_artist),
       CASE WHEN why.reason IS NULL THEN 'pending' ELSE 'skipped' END, why.reason
FROM transfers t
JOIN playlist_items i ON i.playlist_id = t.from_playlist_id
LEFT JOIN platform_tracks tr ON tr.id = i.track_id
LEFT JOIN LATERAL (
  SELECT string_agg(a.name, ', ' ORDER BY ta.position) AS names
  FROM track_artists ta JOIN platform_artists a ON a.id = ta.artist_id
  WHERE ta.track_id = tr.id
) ar ON true
CROSS JOIN LATERAL (
  SELECT CASE WHEN i.kind = 'local_file' THEN 'local_file'
              WHEN i.kind = 'episode' THEN 'not_a_song'
              WHEN i.kind = 'unavailable' OR i.track_id IS NULL THEN 'unavailable_at_source'
         END AS reason
) why
WHERE t.id = $1::bigint
  AND ($2::bigint[] IS NULL OR i.id = ANY ($2::bigint[]))
  AND NOT (t.update_mode = 'add_new' AND EXISTS (
    SELECT 1
    FROM playlist_items d
    WHERE d.playlist_id = t.to_playlist_id
      AND (EXISTS (SELECT 1 FROM manual_matches m
                   WHERE m.profile_id = t.profile_id AND m.from_track_id = i.track_id
                     AND m.to_platform_id = t.to_platform_id AND m.to_track_id = d.track_id)
           OR EXISTS (SELECT 1 FROM song_links a JOIN song_links b ON b.song_id = a.song_id
                      WHERE a.track_id = i.track_id AND b.track_id = d.track_id))
  ));

-- name: set_transfer_status
-- $1 transfer, $2 'running' or 'cancelled'
UPDATE transfers
SET status = $2::text, resume_after = NULL,
    finished_at = CASE WHEN $2::text = 'cancelled' THEN now() END
WHERE id = $1::bigint AND status IN ('queued', 'running', 'waiting_for_quota');

-- name: next_songs_to_send
-- $1 transfer, $2 how many. Always in sending order.
SELECT i.id, i.position, i.status, i.from_track_id, i.to_track_id, t.title, t.version, t.isrc,
       t.duration_ms
FROM transfer_items i LEFT JOIN platform_tracks t ON t.id = i.from_track_id
WHERE i.transfer_id = $1::bigint AND i.status IN ('pending', 'matched')
ORDER BY i.position
LIMIT $2::integer;

-- name: find_known_match
-- $1 transfer item. Looks for an answer already saved, so it costs no search.
-- The person's choice wins, then a song already linked, then the same ISRC.
-- leave_out = true means the person chose to leave this song out.
SELECT * FROM (
  SELECT 1 AS step, m.to_track_id AS track_id, 'person' AS method, 1.000 AS confidence,
         m.to_track_id IS NULL AS leave_out, 0 AS length_gap
  FROM transfer_items i
  JOIN transfers t ON t.id = i.transfer_id
  JOIN manual_matches m ON m.profile_id = t.profile_id AND m.from_track_id = i.from_track_id
                       AND m.to_platform_id = t.to_platform_id
  WHERE i.id = $1::bigint
  UNION ALL
  SELECT 2, b.track_id, b.method, least(a.confidence, b.confidence), false, 0
  FROM transfer_items i
  JOIN transfers t ON t.id = i.transfer_id
  JOIN song_links a ON a.track_id = i.from_track_id
  JOIN song_links b ON b.song_id = a.song_id
  JOIN platform_tracks x ON x.id = b.track_id AND x.platform_id = t.to_platform_id
  WHERE i.id = $1::bigint
  UNION ALL
  SELECT 3, x.id, 'isrc', 1.000, false, abs(x.duration_ms - s.duration_ms)
  FROM transfer_items i
  JOIN transfers t ON t.id = i.transfer_id
  JOIN platform_tracks s ON s.id = i.from_track_id
  JOIN platform_tracks x ON x.isrc = s.isrc AND x.platform_id = t.to_platform_id
  WHERE i.id = $1::bigint
) found
ORDER BY step, confidence DESC, length_gap NULLS LAST
LIMIT 1;

-- Remembering an automatic match: run the next two queries in ONE transaction.

-- name: get_or_create_song
-- $1 source track, $2 matched track. Returns the song they belong to.
WITH known AS (
  SELECT song_id FROM song_links WHERE track_id IN ($1::bigint, $2::bigint)
  ORDER BY (track_id = $1::bigint) DESC LIMIT 1
), made AS (
  INSERT INTO songs (created_at) SELECT now() WHERE NOT EXISTS (SELECT 1 FROM known)
  RETURNING id
)
SELECT song_id FROM known UNION ALL SELECT id FROM made;

-- name: link_track_to_song
-- $1 track, $2 song, $3 'isrc' or 'title_artist_length', $4 confidence from 0 to 1.
-- Run it once for each of the two tracks.
INSERT INTO song_links (track_id, song_id, method, confidence)
VALUES ($1::bigint, $2::bigint, $3::text, $4::numeric)
ON CONFLICT (track_id) DO UPDATE
SET song_id = EXCLUDED.song_id, method = EXCLUDED.method, confidence = EXCLUDED.confidence,
    linked_at = now();

-- name: save_song_result
-- $1 transfer item, $2 status, $3 matched track, $4 reason, $5 method, $6 confidence
-- The reason is required for no_match, skipped and failed.
UPDATE transfer_items
SET status = $2::text, to_track_id = $3::bigint, reason = $4::text, method = $5::text,
    confidence = $6::numeric, attempts = attempts + 1
WHERE id = $1::bigint;

-- name: pause_until_quota_resets
-- $1 transfer, $2 when it may continue. For YouTube's daily limit.
UPDATE transfers SET status = 'waiting_for_quota', resume_after = $2::timestamptz
WHERE id = $1::bigint AND status = 'running';

-- name: transfers_ready_to_continue
SELECT id, profile_id, status FROM transfers
WHERE status = 'queued' OR (status = 'waiting_for_quota' AND resume_after <= now())
ORDER BY created_at;

-- name: set_transfer_destination
-- $1 transfer, $2 the playlist that was created on the other platform
UPDATE transfers SET to_playlist_id = $2::bigint WHERE id = $1::bigint;

-- name: finish_transfer
-- $1 transfer. Changes nothing while songs are still waiting to be sent.
UPDATE transfers t
SET status = CASE WHEN s.no_match + s.failed > 0 THEN 'done_with_errors' ELSE 'done' END,
    resume_after = NULL, finished_at = now()
FROM transfer_summary s
WHERE s.transfer_id = t.id AND t.id = $1::bigint AND t.status IN ('queued', 'running')
  AND NOT EXISTS (SELECT 1 FROM transfer_items i
                  WHERE i.transfer_id = t.id AND i.status IN ('pending', 'matched'))
RETURNING t.status;

-- name: fail_transfer
-- $1 transfer, $2 what went wrong, in words a person can read
UPDATE transfers
SET status = 'failed', error = $2::text, resume_after = NULL, finished_at = now()
WHERE id = $1::bigint AND status IN ('queued', 'running', 'waiting_for_quota');

-- name: transfer_history
-- $1 profile, $2 how many
SELECT t.id, t.playlist_name, pf.name AS from_platform, pt.name AS to_platform, t.status, t.error,
       t.sync_rule_id IS NOT NULL AS was_automatic, t.created_at, t.finished_at,
       s.total, s.added, s.no_match, s.skipped, s.failed
FROM transfers t
JOIN transfer_summary s ON s.transfer_id = t.id
JOIN platforms pf ON pf.id = t.from_platform_id
JOIN platforms pt ON pt.id = t.to_platform_id
WHERE t.profile_id = $1::bigint
ORDER BY t.created_at DESC, t.id DESC
LIMIT $2::integer;

-- name: transfer_songs
-- $1 transfer, $2 profile. Shows which songs were transferred and which were not.
SELECT i.id AS item_id, i.from_position + 1 AS number, i.shown_title AS title,
       i.shown_artist AS artist, i.status, i.reason, x.title AS matched_title,
       x.platform_url AS matched_link, i.confidence
FROM transfer_items i
JOIN transfers t ON t.id = i.transfer_id
LEFT JOIN platform_tracks x ON x.id = i.to_track_id
WHERE t.id = $1::bigint AND t.profile_id = $2::bigint
ORDER BY i.position;
