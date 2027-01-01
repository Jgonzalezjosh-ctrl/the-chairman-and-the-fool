-- Colour themes: what each profile uses, and the ones it made.

-- name: list_themes
-- $1 profile. Its own themes.
SELECT id, name, colors FROM themes WHERE profile_id = $1::bigint ORDER BY id;

-- name: use_premade_theme
-- $1 profile, $2 name of a premade theme
INSERT INTO profile_themes (profile_id, premade)
SELECT id, $2::text FROM profiles WHERE id = $1::bigint
ON CONFLICT (profile_id) DO UPDATE SET premade = EXCLUDED.premade, theme_id = NULL
RETURNING profile_id;

-- name: use_own_theme
-- $1 profile, $2 one of its own themes
INSERT INTO profile_themes (profile_id, premade, theme_id)
SELECT profile_id, 'red', id FROM themes WHERE id = $2::bigint AND profile_id = $1::bigint
ON CONFLICT (profile_id) DO UPDATE SET theme_id = EXCLUDED.theme_id
RETURNING profile_id;

-- name: create_theme
-- $1 profile, $2 name, $3 colours. No row back means the profile has 20 already.
INSERT INTO themes (profile_id, name, colors)
SELECT p.id, $2::text, $3::jsonb FROM profiles p
WHERE p.id = $1::bigint AND (SELECT count(*) FROM themes WHERE profile_id = p.id) < 20
RETURNING id;

-- name: update_theme
-- $1 theme, $2 profile, $3 name, $4 colours
UPDATE themes SET name = $3::text, colors = $4::jsonb
WHERE id = $1::bigint AND profile_id = $2::bigint
RETURNING id;

-- name: delete_theme
-- $1 theme, $2 profile. A profile that uses it goes back to its last premade theme.
DELETE FROM themes WHERE id = $1::bigint AND profile_id = $2::bigint RETURNING id;
