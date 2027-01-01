-- Connections: each profile's Spotify, YouTube Music and Apple Music accounts.

-- name: list_connections
-- $1 profile. One row per platform, also those not connected yet.
SELECT pl.id AS platform_id, pl.name AS platform, c.id AS connection_id,
       coalesce(c.status, 'not_connected') AS status, c.display_name, c.sign_in_again_by,
       c.scopes
FROM platforms pl
LEFT JOIN connections c ON c.platform_id = pl.id AND c.profile_id = $1::bigint
WHERE pl.is_enabled
ORDER BY pl.name;

-- name: save_connection
-- $1 profile, $2 platform, $3 account id, $4 account name, $5 market, $6 scopes,
-- $7 sign in again by. Used for a first sign-in and for signing in again.
INSERT INTO connections (profile_id, platform_id, platform_user_id, display_name, market,
                         scopes, sign_in_again_by)
VALUES ($1::bigint, $2::text, $3::text, $4::text, $5::text, $6::text[], $7::timestamptz)
ON CONFLICT (profile_id, platform_id) DO UPDATE
SET platform_user_id = EXCLUDED.platform_user_id, display_name = EXCLUDED.display_name,
    market = EXCLUDED.market, scopes = EXCLUDED.scopes,
    sign_in_again_by = EXCLUDED.sign_in_again_by,
    status = 'active', authorized_at = now(), purge_by = NULL
RETURNING id;

-- name: save_tokens
-- $1 connection, $2 access token, $3 refresh token, $4 data key, $5 key version,
-- $6 access token ends. Encrypt $2, $3 and $4 in the app BEFORE sending them here.
INSERT INTO connection_tokens (connection_id, access_token_enc, refresh_token_enc,
                               data_key_enc, key_version, access_expires_at)
VALUES ($1::bigint, $2::bytea, $3::bytea, $4::bytea, $5::smallint, $6::timestamptz)
ON CONFLICT (connection_id) DO UPDATE
SET access_token_enc = EXCLUDED.access_token_enc, refresh_token_enc = EXCLUDED.refresh_token_enc,
    data_key_enc = EXCLUDED.data_key_enc, key_version = EXCLUDED.key_version,
    access_expires_at = EXCLUDED.access_expires_at, updated_at = now();

-- name: get_tokens
-- $1 connection. Server only: never send the result to the browser or a log.
SELECT access_token_enc, refresh_token_enc, data_key_enc, key_version, access_expires_at
FROM connection_tokens WHERE connection_id = $1::bigint;

-- name: mark_needs_sign_in
-- $1 connection. Use it when the platform refuses the saved tokens.
UPDATE connections SET status = 'needs_sign_in'
WHERE id = $1::bigint AND status = 'active';

-- Disconnecting: run the next four queries in this order, in ONE transaction.

-- name: disconnect_1_pause_syncs
-- $1 connection. Pauses syncs that send music to this account.
UPDATE sync_rules SET is_enabled = false WHERE to_connection_id = $1::bigint;

-- name: disconnect_2_delete_tokens
-- $1 connection
DELETE FROM connection_tokens WHERE connection_id = $1::bigint;

-- name: disconnect_3_delete_playlists
-- $1 connection. Also deletes the syncs that copy from these playlists.
DELETE FROM playlists WHERE connection_id = $1::bigint;

-- name: disconnect_4_mark
-- $1 connection. cleanup.sql removes what is left before purge_by.
UPDATE connections c
SET status = 'disconnected', purge_by = now() + make_interval(days => pl.delete_within_days)
FROM platforms pl
WHERE pl.id = c.platform_id AND c.id = $1::bigint;
