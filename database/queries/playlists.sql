-- Playlists: see what is saved, share it, and download it.

-- name: list_my_playlists
-- $1 profile. Likes come first.
SELECT p.id, p.name, p.kind, p.cover_url,
       (SELECT hash FROM playlist_covers WHERE playlist_id = p.id) AS cover_hash, p.is_shared, p.fetched_at, pl.name AS platform,
       (SELECT count(*) FROM playlist_items i WHERE i.playlist_id = p.id) AS saved_songs
FROM playlists p
JOIN connections c ON c.id = p.connection_id
JOIN platforms pl ON pl.id = c.platform_id
WHERE c.profile_id = $1::bigint
ORDER BY pl.name, (p.kind = 'likes') DESC, lower(p.name);

-- name: list_shared_playlists
-- $1 profile that is looking. Shows only the playlists other owners picked.
SELECT p.id, p.name, p.kind, p.cover_url,
       (SELECT hash FROM playlist_covers WHERE playlist_id = p.id) AS cover_hash, pl.name AS platform,
       o.id AS owner_profile_id, o.name AS owner_name, pic.updated_at AS owner_picture_updated_at,
       (SELECT count(*) FROM playlist_items i WHERE i.playlist_id = p.id) AS saved_songs
FROM playlists p
JOIN connections c ON c.id = p.connection_id
JOIN platforms pl ON pl.id = c.platform_id
JOIN profiles o ON o.id = c.profile_id
LEFT JOIN profile_pictures pic ON pic.profile_id = o.id
WHERE p.is_shared AND o.id <> $1::bigint
ORDER BY o.slot, lower(p.name);

-- name: set_playlist_sharing
-- $1 playlist, $2 profile (must be the owner), $3 true to share, false to stop
UPDATE playlists p SET is_shared = $3::boolean
FROM connections c
WHERE c.id = p.connection_id AND p.id = $1::bigint AND c.profile_id = $2::bigint
RETURNING p.id, p.is_shared;

-- name: list_playlist_songs
-- $1 playlist, $2 profile that is looking. Empty if it is neither theirs nor shared.
SELECT i.id AS item_id, i.position + 1 AS number, i.kind,
       coalesce(t.title, i.shown_title) AS title,
       coalesce(ar.names, i.shown_artist) AS artists,
       al.title AS album, al.cover_url, t.duration_ms, t.platform_url, i.added_at
FROM playlist_items i
JOIN playlists p ON p.id = i.playlist_id
JOIN connections c ON c.id = p.connection_id
LEFT JOIN platform_tracks t ON t.id = i.track_id
LEFT JOIN platform_albums al ON al.id = t.album_id
LEFT JOIN LATERAL (
  SELECT string_agg(a.name, ', ' ORDER BY ta.position) AS names
  FROM track_artists ta JOIN platform_artists a ON a.id = ta.artist_id
  WHERE ta.track_id = t.id
) ar ON true
WHERE p.id = $1::bigint AND (c.profile_id = $2::bigint OR p.is_shared)
ORDER BY i.position;

-- name: export_playlist
-- $1 playlist, $2 profile. The columns of the CSV or Excel file.
SELECT i.position + 1 AS "Number",
       coalesce(t.title, i.shown_title) AS "Title",
       coalesce(ar.names, i.shown_artist) AS "Artists",
       al.title AS "Album",
       (t.duration_ms / 60000) || ':' || lpad((t.duration_ms / 1000 % 60)::text, 2, '0') AS "Length",
       t.isrc AS "ISRC",
       i.added_at AS "Added",
       pl.name AS "Platform",
       t.platform_url AS "Link"
FROM playlist_items i
JOIN playlists p ON p.id = i.playlist_id
JOIN connections c ON c.id = p.connection_id
JOIN platforms pl ON pl.id = c.platform_id
LEFT JOIN platform_tracks t ON t.id = i.track_id
LEFT JOIN platform_albums al ON al.id = t.album_id
LEFT JOIN LATERAL (
  SELECT string_agg(a.name, ', ' ORDER BY ta.position) AS names
  FROM track_artists ta JOIN platform_artists a ON a.id = ta.artist_id
  WHERE ta.track_id = t.id
) ar ON true
WHERE p.id = $1::bigint AND (c.profile_id = $2::bigint OR p.is_shared)
ORDER BY i.position;
