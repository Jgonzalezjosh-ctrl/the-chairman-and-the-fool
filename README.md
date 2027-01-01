# The Chairman & The Fool

A personal web app that transfers music between Spotify, YouTube Music and Apple Music, and saves your playlists and likes in a database.

> **Status: first version.** Spotify and YouTube Music work in the app's automatic tests, which use stand-ins for both platforms. It has not been tried with real accounts yet. Apple Music comes later.

**To install and start it, follow [docs/setup.md](docs/setup.md). To use it without your PC, follow [docs/deploy.md](docs/deploy.md).**

It is a private, non-commercial project for two people. It runs on one PC, and it can also run on the web behind one shared password.

## Features

### Profiles

- Up to six users, each with a name and a picture. Add, edit and remove them on the Users page.
- Each user picks a colour theme: one of five premade ones, or one they make in the theme editor.
- Each profile connects its own Spotify, YouTube Music and Apple Music accounts.
- On the PC there is no password. The web version has one shared password, which opens every profile.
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
- Playlist covers are saved with the playlist. A "Copy the cover too" box copies the cover to the new playlist, where the platform allows it.

### Songs that were not found

- See whether each song was transferred or not found.
- Pick the closest match, search for the right song yourself, or paste the song's link from the platform it goes to.
- Left a song out? Press "Try again" beside it, in the transfer or in the "Left out" list.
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
| Spotify | In the first version | The owner of the Spotify developer app needs Spotify Premium, and can add [up to five other people](https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers). |
| YouTube Music | In the first version | Uses the YouTube Data API. The [default daily quota](https://developers.google.com/youtube/data/determine_quota_cost) allows 100 searches and at most 200 added songs, so long transfers pause and continue the next day. |
| Apple Music | Later | The official API needs the paid Apple Developer Program (99 USD a year). We are looking for a free way, such as importing a playlist file exported from iTunes. That is untested, and it would only bring music in, not send it to Apple Music. |

Two more limits affect the design:

- Apple's API has no documented way to reorder or remove songs in a playlist, so those syncs would create a new playlist instead.
- Spotify and YouTube do not allow their data to be stored forever, so saved copies need to be refreshed regularly.

## How it will run

- **App:** a web app for one PC or for Render's free plan, made with Node.js and Express. The pages are plain HTML, CSS and JavaScript. On the PC, automatic syncs run only while the app is open. On the web, GitHub wakes the app every two hours to run them.
- **Database:** PostgreSQL, hosted on [Neon](https://neon.com). The tables and queries are in the [database](database/README.md) folder.
- **Secrets:** account tokens, API keys and the database address must never be committed to this repository.

## Folders

| Folder | What is in it |
| --- | --- |
| [database](database/README.md) | Tables, checks and every query the app uses |
| [docs](docs/setup.md) | Steps for the PC and for the web |
| .github | The timer that wakes the web version |
| public | The pages you see |
| server | Platform connections, matching, transfers and syncs |
| scripts | The setup that asks for the keys |
| tests | Automatic tests |

To run the tests, use `npm test`. The tests of the whole app also need `TEST_DATABASE_URL`, the address of an **empty** PostgreSQL database. They delete everything in it, so never use the real one.

## Roadmap

- [x] Create the database tables on Neon.
- [x] Up to six users with their own themes, with Spotify and YouTube Music connections.
- [x] Save and view playlists and likes, with CSV and Excel downloads.
- [x] Transfer music, with a screen to fix songs that were not found.
- [x] Automatic sync.
- [x] A web version with a shared password.
- [ ] Try it with real accounts.
- [ ] Apple Music, once there is a workable way to connect it without the yearly fee.
