# Database

Everything for the app's PostgreSQL database, hosted on Neon.

| File | What it is |
| --- | --- |
| [schema.sql](schema.sql) | Creates all 22 tables and their rules. Run it once, on an empty database. |
| [checks/setup.sql](checks/setup.sql) | Confirms the tables were created. Every row should say OK. |
| [checks/overview.sql](checks/overview.sql) | Shows what the database holds right now. |
| [queries/profiles.sql](queries/profiles.sql) | Profiles, names and pictures |
| [queries/themes.sql](queries/themes.sql) | Colour themes |
| [queries/connections.sql](queries/connections.sql) | Connecting and disconnecting Spotify, YouTube Music and Apple Music |
| [queries/save-music.sql](queries/save-music.sql) | Saving playlists, likes, songs, albums and artists |
| [queries/playlists.sql](queries/playlists.sql) | Viewing, sharing and downloading playlists |
| [queries/covers.sql](queries/covers.sql) | Saving and copying playlist covers |
| [queries/transfers.sql](queries/transfers.sql) | Transferring music and following the result |
| [queries/fix-songs.sql](queries/fix-songs.sql) | Fixing songs that were not found |
| [queries/syncs.sql](queries/syncs.sql) | Daily, weekly and monthly syncs |
| [queries/cleanup.sql](queries/cleanup.sql) | Refreshing and deleting expired copies |
| [queries/app.sql](queries/app.sql) | Extra queries for the app's code, such as saving many songs at once |
| [migrations](migrations) | Later changes to the tables. The app runs them by itself when it starts |

## Set it up on Neon

1. Open the project in Neon and go to **SQL Editor**.
2. Paste all of `schema.sql` and run it once.
3. Paste `checks/setup.sql` and run it. Every row should say OK.

## Which files to run by hand

- **schema.sql and checks:** made to be pasted into Neon's SQL Editor. The checks only read.
- **queries:** made for the app's code. `$1`, `$2` and so on are values the app fills in, so most of them do not run when pasted as they are. Each query starts with a `-- name:` line, and the comment under it explains its values.

Never save the database address, passwords or keys in these files.
