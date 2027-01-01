import { openConnection } from './connections.js';
import { saveCover } from './covers.js';
import { db, isDatabaseDown, transaction } from './db.js';
import { AppError, PauseError, PlatformError } from './errors.js';
import { holdsLease } from './lease.js';
import { refreshPlaylist, saveLikes, savePlaylistInfo, saveTracks } from './library.js';
import { songIdFromLink } from './links.js';
import { ACCEPT, rankMatches, scoreMatch, searchTerms } from './matching.js';
import { planChanges } from './ordering.js';
import { canSetCover } from './platforms/index.js';

const cancelled = new Set();
export const cancelRunning = (id) => cancelled.add(id);
class Cancelled extends Error {}
// Also stops when another copy of the app has taken over. The transfer then continues there.
const stopIfCancelled = (id) => { if (cancelled.has(id) || !holdsLease()) throw new Cancelled(); };

const asSong = (track, platform) => ({
  platform, title: track.title, artists: track.artists.map((a) => a.name), durationMs: track.durationMs,
  isrc: track.isrc, topic: track.extra?.topic,
});

async function sourceSong(trackId) {
  const row = await db.one('song_to_match', trackId);
  return row && {
    platform: row.platform_id, title: row.title, artists: row.artists, durationMs: row.duration_ms,
    isrc: row.isrc, topic: row.extra?.topic,
  };
}

// --- Starting ---

export async function createTransfer(profileId, { playlistId, platformId, destination, toPlaylistId, reversed, itemIds, copyCover }) {
  const playlist = await db.one('get_playlist', playlistId, profileId);
  if (!playlist) throw new AppError('This playlist is not available.', 404);
  const connection = await db.one('get_active_connection', profileId, platformId);
  if (!connection) throw new AppError('Connect this platform first.');
  if (connection.id === playlist.connection_id) throw new AppError('Choose a different platform than the one the playlist is on.');

  copyCover &&= destination !== 'likes' && playlist.kind === 'playlist';
  if (copyCover && !canSetCover(platformId, connection.scopes)) throw new AppError('Sign in to this platform again under Connections, so that the app may set covers.');

  let target = null;
  if (destination === 'likes') target = await saveLikes(connection.id, platformId);
  if (destination === 'existing') {
    const mine = await db.one('get_playlist', toPlaylistId, profileId);
    if (!mine || mine.connection_id !== connection.id || mine.kind !== 'playlist' || !mine.can_edit) {
      throw new AppError('Choose one of your own playlists on that platform.');
    }
    target = await refreshPlaylist(mine.id); // so that songs already there are left out
  }
  return transaction(async (tx) => {
    if (itemIds) {
      const { found } = await tx.one('count_playlist_items', playlistId, itemIds);
      if (!itemIds.length || found !== new Set(itemIds).size) {
        throw new AppError('The playlist was updated meanwhile. Please select the songs again.', 409);
      }
    }
    const row = await tx.one('start_transfer', profileId, playlistId, connection.id, target,
      destination === 'new' ? 'new_playlist' : 'add_new', destination === 'likes' ? false : Boolean(reversed),
      false, destination === 'likes' ? 'likes' : 'playlist', Boolean(itemIds), Boolean(copyCover));
    await tx.rows('add_transfer_songs', row.id, itemIds ?? null);
    return row.id;
  });
}

export async function startSync(syncId) {
  const rule = await db.one('get_sync', syncId);
  if (!rule) return;
  await refreshPlaylist(rule.from_playlist_id);
  if (rule.to_kind === 'likes') {
    const { platform_id: platformId } = await db.one('get_connection', rule.to_connection_id);
    await saveLikes(rule.to_connection_id, platformId);
  } else if (rule.to_playlist_id) {
    const copy = await db.one('get_saved_playlist', rule.to_playlist_id);
    const api = await openConnection(rule.to_connection_id);
    if (await api.exists(copy.platform_playlist_id)) await refreshPlaylist(copy.id, api);
    // The copy was deleted on the platform, so this run makes a new one.
    else await db.rows('delete_saved_playlist', copy.id, rule.profile_id);
  }
  await transaction(async (tx) => {
    const run = await tx.one('start_sync_run', syncId);
    if (!run) return; // paused or disconnected meanwhile
    await tx.rows('schedule_next_run', syncId);
    await tx.rows('add_transfer_songs', run.id, null);
  });
}

// --- Running ---

export async function runTransfer(id) {
  if (!await db.one('run_transfer', id)) return;
  try {
    for (let round = 0; round < 10; round++) {
      const transfer = await db.one('get_transfer', id);
      if (!transfer.to_connection_id) throw new AppError('The account this was going to is no longer connected.');
      const run = new Run(transfer, await openConnection(transfer.to_connection_id));
      await run.work();
      // Nothing comes back if the person fixed a song while the last ones were sent: go around again.
      if (await db.one('finish_transfer', id)) return;
      stopIfCancelled(id);
    }
  } catch (error) {
    if (error instanceof Cancelled) return;
    if (error instanceof PauseError) {
      await db.rows('pause_transfer', id, error.resumeAt, error.message);
      return;
    }
    if (isDatabaseDown(error)) throw error; // it stays "running", and the worker starts it again
    console.error(`Transfer ${id} failed:`, error.message);
    const clear = error instanceof AppError || error instanceof PlatformError;
    await db.rows('fail_transfer', id, clear ? error.message : 'Something unexpected went wrong.');
  } finally {
    cancelled.delete(id);
  }
}

class Run {
  constructor(transfer, api) {
    this.t = transfer;
    this.api = api;
    this.toPlatform = transfer.to_platform_id;
  }

  async work() {
    if (this.t.update_mode === 'match_order') {
      await this.eachChunk('next_songs_to_match', async () => {});
      await this.removeMissing();
      await this.applyOrder();
    } else {
      await this.noteSongsAlreadyThere();
      await this.eachChunk(this.t.to_kind === 'likes' ? 'next_songs_to_like' : 'next_songs_to_send', (songs) => this.send(songs));
      await this.removeMissing();
    }
    await this.copyCover();
    if (this.t.to_playlist_id) {
      // The songs are sent, so a problem with the saved copy is not a reason to report a failure.
      await refreshPlaylist(this.t.to_playlist_id, this.api)
        .catch((error) => console.error('The saved copy was not refreshed:', error.message));
    }
  }

  // The songs are already there, so a refused cover is noted and the transfer still ends well.
  async copyCover() {
    if (!this.t.copy_cover || this.t.cover_status || this.t.to_kind === 'likes' || !this.t.to_playlist_id) return;
    stopIfCancelled(this.t.id);
    const note = (status, problem, hash) => db.rows('note_cover', this.t.id, status, problem ?? null, hash ?? null);
    const from = await db.one('cover_to_copy', this.t.id);
    // Playlists saved by an older version of the app have only the link to their cover.
    const cover = from?.image ? from : from?.cover_url && await saveCover(from.playlist_id, from.cover_url);
    if (!cover) { await note('failed', 'The original has no cover that could be read. Update it from the platform and try again.'); return; }
    if (cover.hash === from.sent_hash) { await note('unchanged'); return; }
    try {
      await this.api.setCover(this.t.to_platform_playlist_id, cover.image);
      await note('copied', null, cover.hash);
    } catch (error) {
      // A used-up daily limit is worth waiting for. Anything shorter would hold up a finished transfer.
      if (error instanceof PauseError && error.resumeAt - Date.now() > 20 * 60_000) throw error;
      if (!(error instanceof PauseError) && !(error instanceof PlatformError)) throw error;
      console.error(`Transfer ${this.t.id}: the cover was refused:`, error.message);
      await note('failed', error.status === 403
        ? (this.toPlatform === 'youtube' ? 'YouTube does not let this channel set its own covers. Check that its phone number is verified on YouTube.' : 'Spotify did not allow it. Only the owner of a playlist can change its cover.')
        : error.message);
    }
  }

  async eachChunk(query, send) {
    for (;;) {
      const items = await db.rows(query, this.t.id, 25);
      if (!items.length) return;
      const ready = [];
      let pause = null;
      for (const item of items) {
        stopIfCancelled(this.t.id);
        if (item.status === 'matched') { ready.push(item); continue; }
        try {
          const trackId = await this.match(item);
          if (trackId) ready.push({ ...item, to_track_id: trackId });
        } catch (error) {
          if (!(error instanceof PauseError)) throw error;
          pause = error; // first send what was already found
          break;
        }
      }
      stopIfCancelled(this.t.id);
      if (ready.length) await send(ready);
      if (pause) throw pause;
    }
  }

  // --- Finding each song on the other platform ---

  async match(item) {
    const save = (status, trackId, reason, method, confidence) => db.rows('save_song_result', item.id, status,
      trackId ?? null, reason ?? null, method ?? null, confidence ?? null);

    const known = await db.one('find_known_match', item.id);
    if (known?.leave_out) { await save('skipped', null, 'person_skipped'); return null; }
    if (known) { await save('matched', known.track_id, null, known.method, known.confidence); return known.track_id; }

    const miss = await db.one('recent_miss', item.id);
    if (miss) {
      await transaction(async (tx) => {
        await tx.rows('repeat_miss', item.id, miss.id);
        await tx.rows('copy_suggestions', item.id, miss.id);
      });
      return null;
    }

    const source = item.from_track_id && await sourceSong(item.from_track_id);
    if (!source) { await save('skipped', null, 'unavailable_at_source'); return null; }
    let found;
    try {
      found = await this.api.findSong(searchTerms(source));
    } catch (error) {
      if (!(error instanceof PlatformError)) throw error;
      await save('failed', null, 'platform_error');
      return null;
    }
    const ranked = rankMatches(source, found.map((track) => ({ ...asSong(track, this.toPlatform), track })))
      .map((r) => ({ track: r.track.track, score: r.score }));
    const ids = await saveTracks(this.toPlatform, ranked.map((r) => r.track));
    const top = ranked[0];
    if (top && top.score >= ACCEPT) {
      const trackId = ids.get(top.track.id);
      const method = source.isrc && source.isrc === top.track.isrc ? 'isrc' : 'title_artist_length';
      await transaction(async (tx) => {
        const { song_id: songId } = await tx.one('get_or_create_song', item.from_track_id, trackId);
        await tx.rows('link_track_to_song', item.from_track_id, songId, method, top.score);
        await tx.rows('link_track_to_song', trackId, songId, method, top.score);
        await tx.rows('save_song_result', item.id, 'matched', trackId, null, method, top.score);
      });
      return trackId;
    }
    const close = ranked.slice(0, 5);
    for (const [n, r] of close.entries()) await db.rows('save_suggestion', item.id, ids.get(r.track.id), n + 1, r.score, 'app');
    await save('no_match', null, close.length ? 'low_confidence' : 'not_in_catalog');
    return null;
  }

  // --- Sending ---

  // If the app was closed between sending a song and noting it, the song is already on the platform.
  async noteSongsAlreadyThere() {
    this.there = new Set();
    if (!this.t.to_playlist_id) return;
    const songs = await db.rows('matched_platform_ids', this.t.id);
    const live = this.t.update_mode === 'add_new' || songs.some((s) => s.status === 'matched')
      ? (await this.api.getItems(this.t.to_platform_playlist_id)).map((i) => i.trackId) : [];
    if (this.t.update_mode === 'add_new') { this.there = new Set(live); return; }
    let next = songs.filter((s) => s.status === 'added').length;
    const done = [];
    for (const song of songs.filter((s) => s.status === 'matched')) {
      if (live[next] !== song.platform_track_id) break;
      done.push(song.id);
      next++;
    }
    if (done.length) await db.rows('mark_added', done);
  }

  async destination() {
    if (!this.t.to_playlist_id) {
      const playlist = await this.api.createPlaylist(this.t.playlist_name ?? 'Playlist', 'Copied with The Chairman & The Fool');
      const { id } = await savePlaylistInfo(this.t.to_connection_id, playlist);
      await db.rows('set_transfer_destination', this.t.id, id);
      if (this.t.sync_rule_id) await db.rows('set_sync_destination', this.t.sync_rule_id, id);
      this.t.to_playlist_id = id;
      this.t.to_platform_playlist_id = playlist.id;
    }
    return this.t.to_platform_playlist_id;
  }

  async send(songs) {
    const platformIds = new Map((await db.rows('platform_ids_of_tracks', songs.map((s) => s.to_track_id)))
      .map((r) => [r.id, r.platform_track_id]));
    const waiting = [];
    const already = [];
    for (const song of songs) {
      const trackId = platformIds.get(song.to_track_id);
      if (this.there.has(trackId)) { already.push(song.id); continue; }
      if (this.t.update_mode === 'add_new') this.there.add(trackId);
      waiting.push({ id: song.id, position: song.position, trackId });
    }
    if (already.length) await db.rows('mark_added', already);
    if (!waiting.length) return;

    if (this.t.to_kind === 'likes') {
      await this.sendGroups(waiting, this.api.likeBatchSize, (group) => this.api.like(group.map((s) => s.trackId)));
      return;
    }
    const playlistId = await this.destination();
    if (this.t.update_mode === 'add_new') {
      await this.sendGroups(waiting, this.api.batchSize, (group) => this.api.insert(playlistId, group.map((s) => s.trackId), null));
      return;
    }
    // A song fixed later goes to its own place, not to the end.
    const added = (await db.rows('matched_platform_ids', this.t.id)).filter((s) => s.status === 'added').map((s) => s.position);
    const placeOf = (song) => added.filter((p) => p < song.position).length;
    const groups = [];
    for (const song of waiting) {
      const last = groups.at(-1);
      if (last && placeOf(last[0]) === placeOf(song)) last.push(song); else groups.push([song]);
    }
    for (const group of groups) {
      await this.sendGroups(group, this.api.batchSize, async (part) => {
        await this.api.insert(playlistId, part.map((s) => s.trackId), placeOf(part[0]));
        added.push(...part.map((s) => s.position));
      });
    }
  }

  // Sends in groups and notes each result at once. If a group is refused, its songs go one by one.
  async sendGroups(songs, size, sendGroup) {
    for (let i = 0; i < songs.length; i += size) {
      stopIfCancelled(this.t.id);
      const group = songs.slice(i, i + size);
      try {
        await sendGroup(group);
        await db.rows('mark_added', group.map((s) => s.id));
      } catch (error) {
        if (!(error instanceof PlatformError)) throw error;
        if (group.length > 1) await this.sendGroups(group, 1, sendGroup);
        else await db.rows('save_song_result', group[0].id, 'failed', null, 'platform_error', null, null);
      }
    }
  }

  // --- Syncs ---

  async removeMissing() {
    if (!this.t.remove_missing || !this.t.sync_rule_id || !this.t.to_playlist_id) return;
    const rows = await db.rows('songs_to_remove', this.t.id);
    if (!rows.length) return;
    const ids = new Map((await db.rows('platform_ids_of_tracks', rows.map((r) => r.track_id))).map((r) => [r.id, r.platform_track_id]));
    await this.api.remove(this.t.to_platform_playlist_id,
      rows.map((r) => ({ itemId: r.platform_item_id, trackId: ids.get(r.track_id) })));
  }

  async applyOrder() {
    let refusedMoves = 0;
    // After a refusal the positions no longer fit, so read the playlist and plan again.
    for (;;) {
      const wanted = await db.rows('matched_platform_ids', this.t.id);
      if (!wanted.length) return;
      const playlistId = await this.destination();
      if (refusedMoves >= 3) {
        console.error(`Transfer ${this.t.id}: the platform refused to reorder some songs.`);
        await this.sendGroups(wanted.filter((w) => w.status === 'matched').map((w) => ({ id: w.id, trackId: w.platform_track_id })),
          this.api.batchSize, (part) => this.api.insert(playlistId, part.map((s) => s.trackId), null));
        return;
      }
      const live = (await this.api.getItems(playlistId)).map((i) => ({ itemId: i.itemId, trackId: i.trackId }));
      const steps = planChanges(live, wanted.map((w) => w.platform_track_id));
      const missing = new Set(steps.filter((s) => s.type === 'insert').map((s) => s.wantedIndex));
      const there = wanted.filter((w, n) => w.status === 'matched' && !missing.has(n)).map((w) => w.id);
      if (there.length) await db.rows('mark_added', there);
      const refused = await this.applySteps(playlistId, steps, wanted);
      if (!refused) return;
      if (refused === 'move') refusedMoves++;
    }
  }

  // Returns what was refused, or null when every step worked.
  async applySteps(playlistId, steps, wanted) {
    for (let i = 0; i < steps.length;) {
      stopIfCancelled(this.t.id);
      const step = steps[i];
      if (step.type === 'move') {
        try {
          await this.api.move(playlistId, step.item, step.from, step.to);
        } catch (error) {
          if (error instanceof PlatformError) return 'move';
          throw error;
        }
        i++;
        continue;
      }
      const group = [step];
      while (group.length < this.api.batchSize && steps[i + group.length]?.type === 'insert'
        && steps[i + group.length].to === step.to + group.length) group.push(steps[i + group.length]);
      const insert = (part) => this.api.insert(playlistId, part.map((s) => s.trackId), part[0].to);
      const note = (part) => db.rows('mark_added', part.map((s) => wanted[s.wantedIndex].id));
      try {
        await insert(group);
        await note(group);
      } catch (error) {
        if (!(error instanceof PlatformError)) throw error;
        // One song in the group is refused. Send them one by one to find it.
        for (const one of group) {
          try {
            if (group.length === 1) throw error;
            await insert([one]);
            await note([one]);
          } catch (again) {
            if (!(again instanceof PlatformError)) throw again;
            await db.rows('save_song_result', wanted[one.wantedIndex].id, 'failed', null, 'platform_error', null, null);
            return 'insert';
          }
        }
      }
      i += group.length;
    }
    return null;
  }
}

// --- Fixing songs by hand ---

// A link leads to exactly one song, and uses none of YouTube's daily searches.
async function openLink(api, id) {
  const tracks = await api.getTracks([id]).catch((error) => {
    if (error instanceof PlatformError && [400, 404].includes(error.status)) return [];
    throw error;
  });
  if (!tracks.length) throw new AppError('There is no song at this link. Check that it opens, and copy it again.');
  return tracks;
}

export async function searchForFix(itemId, profileId, text) {
  const item = await db.one('get_item_to_fix', itemId, profileId);
  if (!item) throw new AppError('This song does not need fixing anymore.', 404);
  if (!item.to_connection_id) throw new AppError('The account this was going to is no longer connected.');
  const api = await openConnection(item.to_connection_id);
  const linked = songIdFromLink(text, item.to_platform_id);
  const found = linked ? await openLink(api, linked) : await api.searchText(text);
  const ids = await saveTracks(item.to_platform_id, found);
  const source = { title: item.title, artists: [item.artist ?? ''], durationMs: item.duration_ms };
  await transaction(async (tx) => {
    await tx.rows('clear_person_search', itemId);
    for (const [n, track] of found.entries()) {
      await tx.rows('save_suggestion', itemId, ids.get(track.id), n + 1,
        scoreMatch(source, asSong(track, item.to_platform_id)), 'person_search');
    }
  });
}
