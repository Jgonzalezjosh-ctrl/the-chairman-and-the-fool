-- Run this in Neon's SQL Editor to see what the database holds right now.
-- It only reads. It changes nothing.
SELECT 'Database size' AS what, pg_size_pretty(pg_database_size(current_database())) AS value
UNION ALL SELECT 'Profiles (6 at most)', count(*)::text FROM profiles
UNION ALL SELECT 'Connected accounts', count(*)::text FROM connections WHERE status = 'active'
UNION ALL SELECT 'Accounts that need a new sign-in', count(*)::text FROM connections WHERE status = 'needs_sign_in'
UNION ALL SELECT 'Saved playlists', count(*)::text FROM playlists WHERE kind = 'playlist'
UNION ALL SELECT 'Saved lists of likes', count(*)::text FROM playlists WHERE kind = 'likes'
UNION ALL SELECT 'Songs in saved lists', count(*)::text FROM playlist_items
UNION ALL SELECT 'Active syncs', count(*)::text FROM sync_rules WHERE is_enabled
UNION ALL SELECT 'Transfers, syncs included', count(*)::text FROM transfers
UNION ALL SELECT 'Songs not found or failed', count(*)::text FROM transfer_items WHERE status IN ('no_match', 'failed');
