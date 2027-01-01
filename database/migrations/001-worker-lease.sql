-- Lets only one running copy of the app (the web one or the one on the PC) do transfers and syncs
-- at a time, so no song is sent twice. The app runs this by itself when it starts.
CREATE TABLE IF NOT EXISTS app_worker (
  id          smallint PRIMARY KEY CHECK (id = 1),
  holder      text NOT NULL,
  held_until  timestamptz NOT NULL
);
