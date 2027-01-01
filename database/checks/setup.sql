-- Run this in Neon's SQL Editor after schema.sql. Every row should say OK.
-- It only reads. It changes nothing.
SELECT what, expected, found, CASE WHEN expected = found THEN 'OK' ELSE 'PROBLEM' END AS result
FROM (
  SELECT 1 AS n, 'Tables' AS what, 22 AS expected, count(*)::int AS found
  FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name IN (
    'profiles', 'profile_pictures', 'themes', 'profile_themes', 'platforms', 'connections', 'connection_tokens', 'songs',
    'platform_albums', 'platform_artists', 'platform_tracks', 'track_artists', 'album_artists',
    'song_links', 'manual_matches', 'playlists', 'playlist_covers', 'playlist_items', 'sync_rules', 'transfers',
    'transfer_items', 'match_candidates')
  UNION ALL
  SELECT 2, 'Platforms', 3, count(*)::int FROM platforms
  WHERE id IN ('spotify', 'apple_music', 'youtube')
  UNION ALL
  SELECT 3, 'Transfer summary view', 1, count(*)::int FROM information_schema.views
  WHERE table_schema = 'public' AND table_name = 'transfer_summary'
  UNION ALL
  SELECT 4, 'Sharing rules', 3, count(*)::int FROM pg_trigger
  WHERE tgname IN ('transfers_source_shared', 'sync_rules_source_shared', 'playlists_sharing_off')
) checks
ORDER BY n;
