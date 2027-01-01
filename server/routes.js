import express, { Router } from 'express';
import { config } from './config.js';
import { disconnect, finishSignIn, getPlatform, openConnection, startSignIn } from './connections.js';
import { db } from './db.js';
import { AppError } from './errors.js';
import { toCsv, toExcel } from './export.js';
import { getJob, refreshPlaylist, startSaving } from './library.js';
import { canSetCover, platforms } from './platforms/index.js';
import { COLORS, isPremade, readable } from '../public/js/themes.js';
import { cancelRunning, createTransfer, searchForFix } from './transfers.js';
import { forgetSyncProblem, syncProblem, wake } from './worker.js';

export const api = Router();
export const pages = Router();

const id = (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new AppError('Not found.', 404);
  return n;
};
const oneOf = (value, options, what) => {
  if (!options.includes(value)) throw new AppError(`Choose ${what}.`);
  return value;
};
const found = (row, message = 'Not found.') => {
  if (!row) throw new AppError(message, 404);
  return row;
};
const nameOf = (body) => {
  const name = String(body?.name ?? '').trim();
  if (!name || name.length > 40) throw new AppError('Write a name of up to 40 letters.');
  return name;
};

// Takes only the known colours, each as #rrggbb.
const colorsOf = (body) => {
  const colors = Object.fromEntries(COLORS.map(([key]) => [key, String(body?.colors?.[key] ?? '').toLowerCase()]));
  if (Object.values(colors).some((c) => !/^#[0-9a-f]{6}$/.test(c))) throw new AppError('Choose every colour.');
  if (!readable(colors)) throw new AppError('The text is too close to the background to read. Make one of them lighter or darker.');
  return colors;
};

api.param('p', (req, res, next, value) => { req.profile = id(value); next(); });
api.param('id', (req, res, next, value) => { req.itemId = id(value); next(); });

// --- Profiles ---
api.get('/state', async (req, res) => res.json({
  isWeb: config.isWeb,
  maxProfiles: 6,
  profiles: await db.rows('list_profiles'),
  configured: Object.fromEntries(Object.values(platforms).map((p) => [p.id, p.isConfigured()])),
}));
api.post('/profiles', async (req, res) => {
  const profile = await db.one('create_profile', nameOf(req.body));
  if (!profile) throw new AppError('All six users are taken.', 409);
  res.status(201).json(profile);
});
api.patch('/profiles/:p', async (req, res) => res.json(found(await db.one('rename_profile', req.profile, nameOf(req.body)))));
api.delete('/profiles/:p', async (req, res) => {
  for (const c of await db.rows('list_connections', req.profile)) {
    if (c.connection_id && c.status !== 'disconnected') await disconnect(req.profile, c.platform_id);
  }
  await db.rows('delete_profile', req.profile);
  res.json({});
});
api.get('/profiles/:p/picture', async (req, res) => {
  const picture = found(await db.one('get_profile_picture', req.profile));
  res.set({ 'content-type': picture.content_type, 'cache-control': 'private, max-age=31536000' }).send(picture.image);
});
api.put('/profiles/:p/picture', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '512kb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new AppError('Choose a JPEG, PNG or WebP picture.');
  await db.rows('save_profile_picture', req.profile, req.get('content-type').split(';')[0], req.body);
  res.json({});
});

api.delete('/profiles/:p/picture', async (req, res) => {
  await db.rows('delete_profile_picture', req.profile);
  res.json({});
});

// --- Themes ---
api.get('/profiles/:p/themes', async (req, res) => res.json(await db.rows('list_themes', req.profile)));
api.put('/profiles/:p/theme', async (req, res) => {
  const { premade, themeId } = req.body ?? {};
  if (!themeId && !isPremade(premade)) throw new AppError('Choose a theme.');
  found(themeId ? await db.one('use_own_theme', req.profile, id(themeId)) : await db.one('use_premade_theme', req.profile, premade));
  res.json({});
});
api.post('/profiles/:p/themes', async (req, res) => {
  const theme = await db.one('create_theme', req.profile, nameOf(req.body), colorsOf(req.body));
  if (!theme) throw new AppError('You can keep up to 20 themes of your own. Delete one first.', 409);
  await db.rows('use_own_theme', req.profile, theme.id);
  res.status(201).json(theme);
});
api.patch('/profiles/:p/themes/:id', async (req, res) => res.json(found(
  await db.one('update_theme', req.itemId, req.profile, nameOf(req.body), colorsOf(req.body)))));
api.delete('/profiles/:p/themes/:id', async (req, res) => res.json(found(await db.one('delete_theme', req.itemId, req.profile))));

// --- Connections ---
api.get('/profiles/:p/connections', async (req, res) => res.json((await db.rows('list_connections', req.profile))
  .map(({ scopes, ...c }) => ({ ...c, can_set_cover: canSetCover(c.platform_id, scopes) }))));
api.delete('/profiles/:p/connections/:platform', async (req, res) => {
  await disconnect(req.profile, req.params.platform);
  res.json({});
});
pages.get('/connect/:platform', async (req, res) => {
  const profileId = id(req.query.profile);
  found((await db.rows('list_profiles')).find((p) => p.id === profileId));
  res.redirect(startSignIn(profileId, req.params.platform));
});
pages.get('/callback/:platform', async (req, res) => {
  const { platform } = req.params;
  let query;
  try {
    const result = await finishSignIn(platform, req.query);
    query = { profile: result.profileId, [result.cancelled ? 'cancelled' : 'connected']: platform };
    if (!result.cancelled) wake();
  } catch (error) {
    console.error('Sign-in failed:', error.message);
    query = { problem: error.status ? error.message : 'The sign-in did not work. Please try again.' };
  }
  res.redirect(`/?${new URLSearchParams(query)}#/connections`);
});

// --- Saving playlists ---
const activeConnection = async (profile, platformId) => found(
  await db.one('get_active_connection', profile, platformId), 'Connect this platform first.');

api.get('/profiles/:p/platforms/:platform/playlists', async (req, res) => {
  const connection = await activeConnection(req.profile, req.params.platform);
  const list = await (await openConnection(connection.id)).listPlaylists();
  const saved = new Set((await db.rows('saved_playlists_of_connection', connection.id)).map((p) => p.platform_playlist_id));
  res.json(list.map((p) => ({
    id: p.id, kind: p.kind, name: p.name, coverUrl: p.coverUrl, itemCount: p.itemCount, ownerName: p.ownerName, saved: saved.has(p.id),
  })));
});
api.post('/profiles/:p/platforms/:platform/save', async (req, res) => {
  const connection = await activeConnection(req.profile, req.params.platform);
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.some((x) => typeof x !== 'string')) throw new AppError('Choose at least one playlist.');
  res.status(202).json(startSaving(connection.id, req.params.platform, ids));
});
api.get('/jobs/:job', (req, res) => res.json(found(getJob(req.params.job))));

// --- Saved playlists ---
api.get('/profiles/:p/playlists', async (req, res) => res.json(await db.rows('list_my_playlists', req.profile)));
api.get('/profiles/:p/shared', async (req, res) => res.json(await db.rows('list_shared_playlists', req.profile)));
const getPlaylist = async (req) => found(await db.one('get_playlist', req.itemId, req.profile), 'This playlist is no longer saved or shared.');
const getMine = async (req) => {
  const playlist = await getPlaylist(req);
  if (!playlist.is_mine) throw new AppError('Only the owner can do this.', 403);
  return playlist;
};
api.get('/profiles/:p/playlists/:id', async (req, res) => res.json({
  ...await getPlaylist(req), songs: await db.rows('list_playlist_songs', req.itemId, req.profile),
}));
api.get('/profiles/:p/playlists/:id/cover', async (req, res) => {
  const cover = found(await db.one('get_cover', req.itemId, req.profile));
  res.set({ 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=604800' }).send(cover.image);
});
api.patch('/profiles/:p/playlists/:id', async (req, res) => {
  await getMine(req);
  res.json(await db.one('set_playlist_sharing', req.itemId, req.profile, req.body?.shared === true));
});
api.post('/profiles/:p/playlists/:id/refresh', async (req, res) => {
  const playlist = await getMine(req);
  await refreshPlaylist(playlist.id);
  res.json({});
});
api.delete('/profiles/:p/playlists/:id', async (req, res) => {
  found(await db.one('delete_saved_playlist', req.itemId, req.profile));
  res.json({});
});
api.get('/profiles/:p/playlists/:id/export.:format', async (req, res) => {
  const format = oneOf(req.params.format, ['csv', 'xlsx'], 'CSV or Excel');
  const playlist = await getPlaylist(req);
  const rows = await db.rows('export_playlist', req.itemId, req.profile);
  // The name is shown by the browser, so characters that Windows refuses in file names are replaced.
  res.attachment(`${playlist.name.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').slice(0, 100)}.${format}`);
  res.send(format === 'csv' ? Buffer.from(toCsv(rows)) : await toExcel(rows));
});

// --- Transfers ---
api.get('/profiles/:p/transfers', async (req, res) => res.json(await db.rows('transfer_history', req.profile, 50)));
api.post('/profiles/:p/transfers', async (req, res) => {
  const b = req.body ?? {};
  getPlatform(b.platform);
  const transferId = await createTransfer(req.profile, {
    playlistId: id(b.playlistId),
    platformId: b.platform,
    destination: oneOf(b.destination, ['new', 'existing', 'likes'], 'where the songs go'),
    toPlaylistId: b.destination === 'existing' ? id(b.toPlaylistId) : null,
    reversed: b.reversed === true,
    itemIds: Array.isArray(b.itemIds) ? b.itemIds.map(id) : null,
    copyCover: b.copyCover === true,
  });
  wake();
  res.status(201).json({ id: transferId });
});
api.get('/profiles/:p/transfers/:id', async (req, res) => {
  const transfer = await db.one('get_transfer', req.itemId);
  if (transfer?.profile_id !== req.profile) throw new AppError('Not found.', 404);
  const [counts, songs] = await Promise.all([
    db.one('transfer_counts', req.itemId), db.rows('transfer_songs', req.itemId, req.profile)]);
  res.json({ ...transfer, ...counts, songs });
});
api.post('/profiles/:p/transfers/:id/cancel', async (req, res) => {
  found(await db.one('cancel_transfer', req.itemId, req.profile), 'This transfer has already ended.');
  cancelRunning(req.itemId);
  res.json({});
});
api.post('/profiles/:p/transfers/:id/retry', async (req, res) => {
  const songs = await db.rows('retry_failed_songs', req.itemId, req.profile);
  if (songs.length) await db.rows('reopen_transfer', req.itemId);
  wake();
  res.json({ songs: songs.length });
});

api.post('/profiles/:p/transfers/:id/cover', async (req, res) => {
  found(await db.one('retry_cover', req.itemId, req.profile), 'There is no cover to try again.');
  await db.rows('reopen_transfer', req.itemId);
  wake();
  res.json({});
});

// --- Songs that were not found ---
api.get('/profiles/:p/left-out', async (req, res) => res.json(await db.rows('list_left_out', req.profile)));
api.post('/profiles/:p/left-out/:id/retry', async (req, res) => {
  found(await db.one('retry_skipped_song', req.itemId, req.profile),
    'This song cannot be tried from here. If it belongs to a sync, open the latest run of that sync.');
  res.json({});
});
api.get('/profiles/:p/fixes', async (req, res) => res.json(await db.rows('list_songs_to_fix', req.profile)));
const getFix = async (req) => found(await db.one('get_item_to_fix', req.itemId, req.profile), 'This song does not need fixing anymore.');
api.get('/profiles/:p/fixes/:id', async (req, res) => res.json({
  ...await getFix(req), suggestions: await db.rows('list_suggestions', req.itemId),
}));
api.post('/profiles/:p/fixes/:id/search', async (req, res) => {
  const text = String(req.body?.text ?? '').trim();
  if (!text) throw new AppError('Write what to search for, or paste a link.');
  await searchForFix(req.itemId, req.profile, text);
  res.json(await db.rows('list_suggestions', req.itemId));
});
api.post('/profiles/:p/fixes/:id/choose', async (req, res) => {
  const picked = found(await db.one('choose_song', req.itemId, id(req.body?.trackId), req.profile), 'This song does not need fixing anymore.');
  await db.rows('reopen_transfer', picked.transfer_id);
  wake();
  res.json({});
});
api.post('/profiles/:p/fixes/:id/skip', async (req, res) => {
  found(await db.one('leave_song_out', req.itemId, req.profile), 'This song does not need fixing anymore.');
  res.json({});
});

// --- Automatic syncs ---
const syncOptions = (b) => {
  const order = oneOf(b.order, ['new', 'same', 'inverted'], 'what to update');
  return {
    frequency: oneOf(b.frequency, ['daily', 'weekly', 'monthly'], 'daily, weekly or monthly'),
    mode: order === 'new' ? 'add_new' : 'match_order',
    reversed: order === 'inverted',
    removeMissing: b.removeMissing === true,
    copyCover: b.copyCover === true,
  };
};
const checkCover = (platformId, scopes) => {
  if (!canSetCover(platformId, scopes)) throw new AppError('Sign in to this platform again under Connections, so that the app may set covers.');
};
api.get('/profiles/:p/syncs', async (req, res) => res.json(
  (await db.rows('list_syncs', req.profile)).map(({ to_scopes: scopes, ...s }) => ({ ...s, can_set_cover: canSetCover(s.to_platform, scopes), problem: syncProblem(s.id) }))));
api.post('/profiles/:p/syncs', async (req, res) => {
  const b = req.body ?? {};
  const o = syncOptions(b);
  const likes = b.destination === 'likes';
  if (likes && o.mode !== 'add_new') throw new AppError('Likes have no order of their own. Choose "New songs only".');
  getPlatform(b.platform);
  const playlist = found(await db.one('get_playlist', id(b.playlistId), req.profile));
  const connection = await activeConnection(req.profile, b.platform);
  if (connection.id === playlist.connection_id) throw new AppError('Choose a different platform than the one the playlist is on.');
  const copyCover = o.copyCover && !likes && playlist.kind === 'playlist';
  if (copyCover) checkCover(b.platform, connection.scopes);
  const first = b.firstRun ? new Date(b.firstRun) : new Date();
  if (Number.isNaN(first.getTime())) throw new AppError('Choose when the first sync runs.');
  const timeZone = Intl.supportedValuesOf('timeZone').includes(b.timeZone) ? b.timeZone : 'UTC';
  try {
    const row = await db.one('create_sync', req.profile, playlist.id, connection.id, null, likes ? 'likes' : 'playlist',
      o.frequency, o.mode, o.reversed, o.removeMissing, timeZone, first, copyCover);
    wake();
    res.status(201).json(row);
  } catch (error) {
    if (error.code === '23505') throw new AppError('This playlist already syncs to that platform. Change that sync instead.', 409);
    throw error;
  }
});
api.patch('/profiles/:p/syncs/:id', async (req, res) => {
  const sync = found((await db.rows('list_syncs', req.profile)).find((s) => s.id === req.itemId));
  if (typeof req.body?.enabled === 'boolean') {
    await db.rows('pause_or_resume_sync', sync.id, req.profile, req.body.enabled);
  } else {
    const o = syncOptions(req.body ?? {});
    if (sync.to_kind === 'likes' && o.mode !== 'add_new') throw new AppError('Likes have no order of their own. Choose "New songs only".');
    const copyCover = o.copyCover && sync.to_kind !== 'likes' && sync.from_kind === 'playlist';
    if (copyCover && !sync.copy_cover) checkCover(sync.to_platform, sync.to_scopes);
    await db.rows('change_sync', sync.id, req.profile, o.frequency, o.mode, o.reversed, o.removeMissing, copyCover);
  }
  forgetSyncProblem(sync.id);
  wake();
  res.json({});
});
api.post('/profiles/:p/syncs/:id/run', async (req, res) => {
  found(await db.one('run_sync_now', req.itemId, req.profile), 'Resume this sync first.');
  forgetSyncProblem(req.itemId);
  wake();
  res.json({});
});
api.delete('/profiles/:p/syncs/:id', async (req, res) => {
  await db.rows('delete_sync', req.itemId, req.profile);
  res.json({});
});
api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
