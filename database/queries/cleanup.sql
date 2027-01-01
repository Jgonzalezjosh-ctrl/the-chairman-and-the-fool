-- Cleanup: Spotify and YouTube do not allow saved copies to be kept forever.
-- When the app opens, and once a day while it is open: first refresh what the two
-- "to refresh" queries list, then run every query from clear_expired_songs down, in order.

-- name: playlists_to_refresh
-- Saved playlists that expire within a day and whose account is connected.
SELECT p.id, p.connection_id, p.platform_playlist_id, p.expires_at
FROM playlists p JOIN connections c ON c.id = p.connection_id
WHERE p.expires_at < now() + interval '1 day' AND c.status = 'active'
ORDER BY p.expires_at;

-- name: tracks_to_refresh
-- Tracks that expire within a day and are still used by a playlist or a person's choice.
SELECT t.id, t.platform_id, t.platform_track_id, t.expires_at
FROM platform_tracks t
WHERE t.expires_at < now() + interval '1 day'
  AND (EXISTS (SELECT 1 FROM playlist_items i WHERE i.track_id = t.id)
       OR EXISTS (SELECT 1 FROM manual_matches m WHERE t.id IN (m.from_track_id, m.to_track_id)))
ORDER BY t.expires_at;

-- name: clear_expired_songs
DELETE FROM playlist_items i USING playlists p
WHERE p.id = i.playlist_id AND p.expires_at <= now();

-- name: blank_expired_synced_playlists
-- Playlists used by a sync keep their row, so the sync itself is not lost.
WITH covers AS (
  DELETE FROM playlist_covers pc USING playlists p WHERE p.id = pc.playlist_id AND p.expires_at <= now()
)
UPDATE playlists p
SET name = 'Needs refresh', description = NULL, owner_id = NULL, owner_name = NULL,
    cover_url = NULL, platform_url = NULL, platform_version = NULL, item_count = NULL, extra = '{}'
WHERE p.expires_at <= now() AND p.name <> 'Needs refresh'
  AND EXISTS (SELECT 1 FROM sync_rules r WHERE p.id IN (r.from_playlist_id, r.to_playlist_id));

-- name: delete_expired_playlists
DELETE FROM playlists p
WHERE p.expires_at <= now()
  AND NOT EXISTS (SELECT 1 FROM sync_rules r WHERE p.id IN (r.from_playlist_id, r.to_playlist_id));

-- name: clear_old_transfer_names
-- The history keeps its counts but loses the song names.
WITH old AS (
  UPDATE transfers SET playlist_name = NULL
  WHERE details_expire_at <= now() AND playlist_name IS NOT NULL
)
UPDATE transfer_items i SET shown_title = NULL, shown_artist = NULL
FROM transfers t
WHERE t.id = i.transfer_id AND t.details_expire_at <= now()
  AND (i.shown_title IS NOT NULL OR i.shown_artist IS NOT NULL);

-- name: delete_unused_tracks
-- Tracks in no playlist and no remembered choice, once they expire or once the last account
-- on that platform was disconnected.
DELETE FROM platform_tracks t
WHERE NOT EXISTS (SELECT 1 FROM playlist_items i WHERE i.track_id = t.id)
  AND ((t.expires_at <= now()
        AND NOT EXISTS (SELECT 1 FROM manual_matches m WHERE t.id IN (m.from_track_id, m.to_track_id)))
       OR NOT EXISTS (SELECT 1 FROM connections c
                      WHERE c.platform_id = t.platform_id AND c.status <> 'disconnected'));

-- name: delete_unused_albums
DELETE FROM platform_albums a
WHERE NOT EXISTS (SELECT 1 FROM platform_tracks t WHERE t.album_id = a.id);

-- name: delete_unused_artists
DELETE FROM platform_artists a
WHERE NOT EXISTS (SELECT 1 FROM track_artists ta WHERE ta.artist_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM album_artists aa WHERE aa.artist_id = a.id);

-- name: delete_unused_songs
DELETE FROM songs s WHERE NOT EXISTS (SELECT 1 FROM song_links l WHERE l.song_id = s.id);

-- name: clear_disconnected_accounts
-- Removes the account details that are left after a disconnect.
UPDATE connections
SET platform_user_id = NULL, display_name = NULL, market = NULL, scopes = '{}'
WHERE status = 'disconnected' AND (platform_user_id IS NOT NULL OR display_name IS NOT NULL);
