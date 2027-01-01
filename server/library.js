import { randomUUID } from 'node:crypto';
import { openConnection } from './connections.js';
import { saveCover } from './covers.js';
import { db, transaction } from './db.js';
import { AppError, PauseError } from './errors.js';

const uniqueBy = (list, key) => [...new Map(list.map((x) => [x[key], x])).values()];
const idMap = (rows) => new Map(rows.map((r) => [r.key, r.id]));

// Saves songs with their albums and artists. Returns a map from the platform's id to ours.
// Lists are sorted, so that two saves at once never wait for each other in a circle.
export async function saveTracks(platformId, tracks) {
  const saved = new Map();
  const all = uniqueBy(tracks, 'id').sort((a, b) => (a.id < b.id ? -1 : 1));
  const sorted = (list) => JSON.stringify(uniqueBy(list, 'id').sort((a, b) => (a.id < b.id ? -1 : 1)));
  for (let i = 0; i < all.length; i += 500) {
    const part = all.slice(i, i + 500);
    await transaction(async (tx) => {
      const albumList = uniqueBy(part.map((t) => t.album).filter(Boolean), 'id');
      const artists = idMap(await tx.rows('save_artists_bulk', platformId,
        sorted([...part, ...albumList].flatMap((x) => x.artists ?? []))));
      const albums = idMap(await tx.rows('save_albums_bulk', platformId, sorted(albumList)));
      const rows = idMap(await tx.rows('save_tracks_bulk', platformId,
        JSON.stringify(part.map((t) => ({ ...t, album: undefined, album_id: albums.get(t.album?.id) ?? null })))));
      const credits = (list, ids, column) => JSON.stringify(list.flatMap((x) => uniqueBy(x.artists ?? [], 'id')
        .map((a, position) => ({ [column]: ids.get(x.id), artist_id: artists.get(a.id), position }))));
      await tx.rows('clear_album_artists', [...albums.values()]);
      await tx.rows('replace_album_artists', credits(albumList, albums, 'album_id'));
      await tx.rows('clear_track_artists', [...rows.values()]);
      await tx.rows('replace_track_artists', credits(part, rows, 'track_id'));
      for (const [key, id] of rows) saved.set(key, id);
    });
  }
  return saved;
}

const savePlaylistRow = (client, connectionId, p) => client.one('save_playlist', connectionId, p.id, p.kind, p.name,
  p.description ?? null, p.ownerId ?? null, p.ownerName ?? null, p.visibility ?? null, p.isCollaborative ?? null,
  p.canEdit ?? null, p.coverUrl ?? null, p.url ?? null, p.version ?? null, p.itemCount ?? null, null);

// Reads one playlist from the platform and saves it with all its songs. Returns our id.
export async function savePlaylist(connectionId, platformId, api, playlist, onProgress) {
  const items = await api.getItems(playlist.id, onProgress);
  const tracks = await saveTracks(platformId, items.map((i) => i.track).filter(Boolean));
  const cover = playlist.coverUrl ?? items.find((i) => i.track?.album?.coverUrl)?.track.album.coverUrl
    ?? items.find((i) => i.track?.extra?.cover)?.track.extra.cover;
  const saved = await transaction(async (tx) => {
    const { id } = await savePlaylistRow(tx, connectionId, { ...playlist, coverUrl: cover, itemCount: items.length });
    await tx.rows('clear_playlist_items', id);
    await tx.rows('save_playlist_items', id, JSON.stringify(items.map((i) => ({
      track_id: i.track ? tracks.get(i.track.id) : null, kind: i.kind, platform_item_id: i.itemId,
      shown_title: i.shownTitle, shown_artist: i.shownArtist, added_at: i.addedAt, added_by: i.addedBy,
    }))));
    return id;
  });
  if (playlist.kind === 'playlist') await saveCover(saved, cover);
  return saved;
}

export const savePlaylistInfo = (connectionId, playlist) => savePlaylistRow(db, connectionId, playlist);

export async function refreshPlaylist(playlistId, api) {
  const row = await db.one('get_saved_playlist', playlistId);
  if (!row) throw new AppError('This playlist is no longer saved.', 404);
  api ??= await openConnection(row.connection_id);
  return savePlaylist(row.connection_id, row.platform_id, api, await api.getPlaylist(row.platform_playlist_id));
}

export async function saveLikes(connectionId, platformId) {
  const api = await openConnection(connectionId);
  return savePlaylist(connectionId, platformId, api, await api.likes());
}

// --- Saving several playlists while the person watches the progress ---
const jobs = new Map();
export const getJob = (id) => jobs.get(id);

export function startSaving(connectionId, platformId, playlistIds) {
  for (const old of jobs.values()) {
    if (old.connectionId === connectionId && !old.finished) throw new AppError('This account is already being saved. Please wait for it to finish.', 409);
  }
  for (const [id, job] of jobs) if (job.finished) jobs.delete(id);
  const job = { id: randomUUID(), connectionId, done: 0, total: playlistIds.length, current: null, errors: [], finished: false };
  jobs.set(job.id, job);
  (async () => {
    const api = await openConnection(connectionId);
    const wanted = new Set(playlistIds);
    const list = (await api.listPlaylists()).filter((p) => wanted.has(p.id));
    job.total = list.length;
    for (const playlist of list) {
      job.current = playlist.name;
      try {
        await savePlaylist(connectionId, platformId, api, playlist);
      } catch (error) {
        if (error instanceof PauseError) throw error;
        console.error('A playlist could not be saved:', error.message);
        job.errors.push(`${playlist.name}: could not be saved`);
      }
      job.done++;
    }
  })().catch((error) => {
    console.error('Saving stopped:', error.message);
    job.errors.push(error instanceof PauseError || error instanceof AppError ? error.message : 'Saving stopped because of an unexpected error.');
  }).finally(() => { job.finished = true; job.current = null; });
  return job;
}

// --- Keeping saved copies fresh, and deleting what may not be kept ---
export async function dailyCleanup() {
  for (const p of await db.rows('playlists_to_refresh')) {
    try { await refreshPlaylist(p.id); } catch (error) { console.error(`Playlist ${p.id} was not refreshed:`, error.message); }
  }
  const byPlatform = Map.groupBy(await db.rows('tracks_to_refresh'), (t) => t.platform_id);
  for (const [platformId, tracks] of byPlatform) {
    try {
      const connection = await db.one('any_active_connection', platformId);
      if (!connection) continue;
      const api = await openConnection(connection.id);
      await saveTracks(platformId, await api.getTracks(tracks.map((t) => t.platform_track_id)));
    } catch (error) { console.error(`${platformId} songs were not refreshed:`, error.message); }
  }
  for (const name of ['clear_expired_songs', 'blank_expired_synced_playlists', 'delete_expired_playlists',
    'clear_old_transfer_names', 'delete_unused_tracks', 'delete_unused_albums', 'delete_unused_artists',
    'delete_unused_songs', 'clear_disconnected_accounts']) await db.rows(name);
}
