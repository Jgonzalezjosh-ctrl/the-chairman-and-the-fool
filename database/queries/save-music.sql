-- Saving music: store what a platform sends about playlists, likes and songs.
-- Order: album and artists, then track, then playlist, then its items.
-- expires_at comes from platforms.refresh_days, because saved copies may not be kept forever.

-- name: save_album
-- $1 platform, $2 album id there, $3 title, $4 type, $5 upc, $6 release date,
-- $7 total tracks, $8 cover link, $9 link, $10 other fields
INSERT INTO platform_albums (platform_id, platform_album_id, title, album_type, upc, release_date,
                             total_tracks, cover_url, platform_url, extra, expires_at)
SELECT pl.id, $2::text, $3::text, $4::text, $5::text, $6::text, $7::integer, $8::text, $9::text,
       coalesce($10::jsonb, '{}'), now() + make_interval(days => pl.refresh_days)
FROM platforms pl WHERE pl.id = $1::text
ON CONFLICT (platform_id, platform_album_id) DO UPDATE
SET title = EXCLUDED.title, album_type = EXCLUDED.album_type, upc = EXCLUDED.upc,
    release_date = EXCLUDED.release_date, total_tracks = EXCLUDED.total_tracks,
    cover_url = EXCLUDED.cover_url, platform_url = EXCLUDED.platform_url,
    extra = EXCLUDED.extra, fetched_at = now(), expires_at = EXCLUDED.expires_at
RETURNING id;

-- name: save_artist
-- $1 platform, $2 artist id there, $3 name, $4 picture link, $5 link, $6 other fields
INSERT INTO platform_artists (platform_id, platform_artist_id, name, image_url, platform_url,
                              extra, expires_at)
SELECT pl.id, $2::text, $3::text, $4::text, $5::text, coalesce($6::jsonb, '{}'),
       now() + make_interval(days => pl.refresh_days)
FROM platforms pl WHERE pl.id = $1::text
ON CONFLICT (platform_id, platform_artist_id) DO UPDATE
SET name = EXCLUDED.name, image_url = EXCLUDED.image_url, platform_url = EXCLUDED.platform_url,
    extra = EXCLUDED.extra, fetched_at = now(), expires_at = EXCLUDED.expires_at
RETURNING id;

-- name: save_track
-- $1 platform, $2 track id there, $3 album (our id), $4 title, $5 version, $6 isrc,
-- $7 length in ms, $8 explicit, $9 disc, $10 track number, $11 link, $12 other fields
INSERT INTO platform_tracks (platform_id, platform_track_id, album_id, title, version, isrc,
                             duration_ms, is_explicit, disc_number, track_number, platform_url,
                             extra, expires_at)
SELECT pl.id, $2::text, $3::bigint, $4::text, $5::text, $6::text, $7::integer, $8::boolean,
       $9::integer, $10::integer, $11::text, coalesce($12::jsonb, '{}'),
       now() + make_interval(days => pl.refresh_days)
FROM platforms pl WHERE pl.id = $1::text
ON CONFLICT (platform_id, platform_track_id) DO UPDATE
SET album_id = EXCLUDED.album_id, title = EXCLUDED.title, version = EXCLUDED.version,
    isrc = EXCLUDED.isrc, duration_ms = EXCLUDED.duration_ms, is_explicit = EXCLUDED.is_explicit,
    disc_number = EXCLUDED.disc_number, track_number = EXCLUDED.track_number,
    platform_url = EXCLUDED.platform_url, extra = EXCLUDED.extra, fetched_at = now(),
    expires_at = EXCLUDED.expires_at
RETURNING id;

-- name: save_track_artist
-- $1 track, $2 artist, $3 place in the credits (0 is first)
INSERT INTO track_artists (track_id, artist_id, position)
VALUES ($1::bigint, $2::bigint, $3::smallint)
ON CONFLICT (track_id, position) DO UPDATE SET artist_id = EXCLUDED.artist_id;

-- name: save_album_artist
-- $1 album, $2 artist, $3 place in the credits (0 is first)
INSERT INTO album_artists (album_id, artist_id, position)
VALUES ($1::bigint, $2::bigint, $3::smallint)
ON CONFLICT (album_id, position) DO UPDATE SET artist_id = EXCLUDED.artist_id;

-- name: save_playlist
-- $1 connection, $2 playlist id there, $3 'playlist' or 'likes', $4 name, $5 description,
-- $6 owner id, $7 owner name, $8 visibility, $9 collaborative, $10 can edit, $11 cover link,
-- $12 link, $13 platform version, $14 item count, $15 other fields
-- Saving again never changes is_shared, which belongs to the profile's owner.
INSERT INTO playlists (connection_id, platform_playlist_id, kind, name, description, owner_id,
                       owner_name, visibility, is_collaborative, can_edit, cover_url, platform_url,
                       platform_version, item_count, extra, expires_at)
SELECT c.id, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::boolean,
       $10::boolean, $11::text, $12::text, $13::text, $14::integer, coalesce($15::jsonb, '{}'),
       now() + make_interval(days => pl.refresh_days)
FROM connections c JOIN platforms pl ON pl.id = c.platform_id
WHERE c.id = $1::bigint
ON CONFLICT (connection_id, platform_playlist_id) DO UPDATE
SET name = EXCLUDED.name, description = EXCLUDED.description, owner_id = EXCLUDED.owner_id,
    owner_name = EXCLUDED.owner_name, visibility = EXCLUDED.visibility,
    is_collaborative = EXCLUDED.is_collaborative, can_edit = EXCLUDED.can_edit,
    cover_url = EXCLUDED.cover_url, platform_url = EXCLUDED.platform_url,
    platform_version = EXCLUDED.platform_version, item_count = EXCLUDED.item_count,
    extra = EXCLUDED.extra, fetched_at = now(), expires_at = EXCLUDED.expires_at
RETURNING id;

-- To refresh a playlist's songs, run the next two queries in ONE transaction.

-- name: clear_playlist_items
-- $1 playlist
DELETE FROM playlist_items WHERE playlist_id = $1::bigint;

-- name: save_playlist_items
-- $1 playlist, $2 a JSON list in playlist order. Each entry can have: track_id, kind,
-- platform_item_id, shown_title, shown_artist, added_at, added_by, note
INSERT INTO playlist_items (playlist_id, position, track_id, kind, platform_item_id, shown_title,
                            shown_artist, added_at, added_by, note)
SELECT $1::bigint, e.n - 1, (e.v->>'track_id')::bigint, coalesce(e.v->>'kind', 'track'),
       e.v->>'platform_item_id', e.v->>'shown_title', e.v->>'shown_artist',
       (e.v->>'added_at')::timestamptz, e.v->>'added_by', e.v->>'note'
FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS e(v, n);
