# The Chairman & The Fool

A personal web app that transfers music between Spotify, YouTube Music and Apple Music, and saves your playlists and likes in a database.

> **Status: planning.** The features below are the plan. The database is designed, and there is no app to run yet.

It is a private, non-commercial project for two people. For now it runs only on one PC.

## Features

### Profiles

- Choose between up to three profiles, each with a name and a picture.
- Each profile connects its own Spotify, YouTube Music and Apple Music accounts.
- There is no app login or password for now. Anyone at the PC can open any profile.
- A profile can share playlists with the others, who see and copy only the ones its owner picks. Shared playlists appear in a separate section with the owner's profile picture.

### Saved music

- Save playlists and likes in the database.
- Open any saved playlist to see its songs.
- Download a playlist's song list as a CSV or Excel file.

### Transfers

- Transfer music in any direction between the three platforms.
- Transfer the whole playlist or only selected songs.
- Keep the original order or invert it.
- Choose where likes go: only saved in the database, or also sent to another platform.

### Songs that were not found

- See whether each song was transferred or not found.
- Pick the closest match, or search for the right song yourself.
- During an automatic sync, a song that is not found is skipped and marked with an error. You can fix it right away, without waiting for the next sync.

### Automatic sync

Each synced playlist runs daily, weekly or monthly, with one of these options:

| Option | What it does |
| --- | --- |
| New songs only | Adds songs that are new in the original playlist |
| Same order | Checks the order and makes the copy match it |
| Inverted order | Checks the order and makes the copy the reverse of it |

You can also choose whether songs removed from the original are removed from the copy.

### Look

The color scheme takes its reference from Apple Music.

## Platforms

| Platform | Plan | Limits to know about |
| --- | --- | --- |
| Spotify | Proposed for the first version | The owner of the Spotify developer app needs Spotify Premium, and can add [up to five other people](https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers). |
| YouTube Music | Proposed for the first version | Uses the YouTube Data API. The [default daily quota](https://developers.google.com/youtube/data/determine_quota_cost) allows 100 searches and at most 200 added songs, so long transfers pause and continue the next day. |
| Apple Music | Proposed for later | The official API needs the paid Apple Developer Program (99 USD a year). We are looking for a free way, such as importing a playlist file exported from iTunes. That is untested, and it would only bring music in, not send it to Apple Music. |

Two more limits affect the design:

- Apple's API has no documented way to reorder or remove songs in a playlist, so those syncs would create a new playlist instead.
- Spotify and YouTube do not allow their data to be stored forever, so saved copies need to be refreshed regularly.

## How it will run

- **App:** a web app running locally on one PC. Automatic syncs run only while the app is open.
- **Database:** PostgreSQL, hosted on [Neon](https://neon.com). The tables and queries are in the [database](database/README.md) folder.
- **Secrets:** account tokens, API keys and the database address must never be committed to this repository.

## Roadmap

1. Create the database tables on Neon.
2. Build the three profiles and connect Spotify and YouTube Music.
3. Save and view playlists and likes, with CSV and Excel downloads.
4. Transfer music, with a screen to fix songs that were not found.
5. Add automatic sync.
6. Add Apple Music, once there is a workable way to connect it.

## Still to decide

- How to support Apple Music without the yearly fee.
- Which language and framework to build the app with.
