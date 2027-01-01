-- Up to six profiles instead of three, and a colour theme for each. The app runs this by itself
-- when it starts. It keeps every profile, and does nothing when it was done before.
SELECT pg_advisory_xact_lock(4217); -- the web and PC copies may start together

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
             WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_slot_check'
               AND pg_get_constraintdef(oid) !~ '\m6\M') THEN
    ALTER TABLE profiles DROP CONSTRAINT profiles_slot_check;
    ALTER TABLE profiles ADD CONSTRAINT profiles_slot_check CHECK (slot BETWEEN 1 AND 6);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS themes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id  bigint NOT NULL REFERENCES profiles ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  colors      jsonb NOT NULL CHECK (jsonb_typeof(colors) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, profile_id)
);
CREATE INDEX IF NOT EXISTS themes_profile_idx ON themes (profile_id);

-- What each profile uses: one of its own themes, or else a premade one.
CREATE TABLE IF NOT EXISTS profile_themes (
  profile_id  bigint PRIMARY KEY REFERENCES profiles ON DELETE CASCADE,
  premade     text NOT NULL,
  theme_id    bigint,
  FOREIGN KEY (theme_id, profile_id) REFERENCES themes (id, profile_id) ON DELETE SET NULL (theme_id)
);
