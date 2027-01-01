-- Playlist covers: saving them with the playlist, and copying them in a transfer.

-- name: save_cover
-- $1 playlist, $2 square JPEG, $3 its hash
INSERT INTO playlist_covers (playlist_id, image, hash) VALUES ($1::bigint, $2::bytea, $3::text)
ON CONFLICT (playlist_id) DO UPDATE SET image = EXCLUDED.image, hash = EXCLUDED.hash, updated_at = now()
WHERE playlist_covers.hash <> EXCLUDED.hash;

-- name: delete_cover
-- $1 playlist
DELETE FROM playlist_covers WHERE playlist_id = $1::bigint;

-- name: get_cover
-- $1 playlist, $2 profile that is looking. No row if the playlist is neither theirs nor shared.
SELECT pc.image, pc.hash
FROM playlist_covers pc
JOIN playlists p ON p.id = pc.playlist_id
JOIN connections c ON c.id = p.connection_id
WHERE p.id = $1::bigint AND (c.profile_id = $2::bigint OR p.is_shared);

-- name: cover_to_copy
-- $1 transfer. The original's cover, and the hash of the one that its sync sent last.
SELECT p.id AS playlist_id, p.cover_url, pc.image, pc.hash, r.cover_hash AS sent_hash
FROM transfers t
JOIN playlists p ON p.id = t.from_playlist_id
LEFT JOIN playlist_covers pc ON pc.playlist_id = p.id
LEFT JOIN sync_rules r ON r.id = t.sync_rule_id
WHERE t.id = $1::bigint;

-- name: note_cover
-- $1 transfer, $2 copied, unchanged or failed, $3 what went wrong, $4 hash of the cover
WITH done AS (
  UPDATE transfers SET cover_status = $2::text, cover_error = $3::text WHERE id = $1::bigint
  RETURNING sync_rule_id
)
UPDATE sync_rules r SET cover_hash = $4::text FROM done
WHERE r.id = done.sync_rule_id AND $2::text = 'copied';

-- name: retry_cover
-- $1 transfer, $2 profile. Run reopen_transfer next.
UPDATE transfers SET cover_status = NULL, cover_error = NULL
WHERE id = $1::bigint AND profile_id = $2::bigint AND copy_cover AND cover_status = 'failed'
  AND status IN ('done', 'done_with_errors')
RETURNING id;
