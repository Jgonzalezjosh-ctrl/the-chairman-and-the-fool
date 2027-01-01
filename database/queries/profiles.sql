-- Profiles: names, pictures, colour themes and the six-profile limit.

-- name: list_profiles
-- For the "choose a profile" screen.
SELECT p.id, p.slot, p.name, pic.updated_at AS picture_updated_at,
       coalesce(pt.premade, 'red') AS theme, pt.theme_id, t.colors AS theme_colors
FROM profiles p
LEFT JOIN profile_pictures pic ON pic.profile_id = p.id
LEFT JOIN profile_themes pt ON pt.profile_id = p.id
LEFT JOIN themes t ON t.id = pt.theme_id
ORDER BY p.slot;

-- name: create_profile
-- $1 name. Takes the first free slot. No row back means all six are taken.
INSERT INTO profiles (slot, name)
SELECT s, $1::text
FROM generate_series(1, 6) AS s
WHERE NOT EXISTS (SELECT 1 FROM profiles WHERE slot = s)
ORDER BY s
LIMIT 1
RETURNING id, slot, name;

-- name: rename_profile
-- $1 profile, $2 new name
UPDATE profiles SET name = $2::text WHERE id = $1::bigint RETURNING id, name;

-- name: get_profile_picture
-- $1 profile
SELECT content_type, image FROM profile_pictures WHERE profile_id = $1::bigint;

-- name: save_profile_picture
-- $1 profile, $2 content type, $3 image (JPEG, PNG or WebP, up to 512 KB)
INSERT INTO profile_pictures (profile_id, content_type, image)
VALUES ($1::bigint, $2::text, $3::bytea)
ON CONFLICT (profile_id) DO UPDATE
SET content_type = EXCLUDED.content_type, image = EXCLUDED.image, updated_at = now();

-- name: delete_profile_picture
-- $1 profile
DELETE FROM profile_pictures WHERE profile_id = $1::bigint;

-- name: delete_profile
-- $1 profile. Also deletes its connections, saved playlists, syncs and history.
DELETE FROM profiles WHERE id = $1::bigint;
