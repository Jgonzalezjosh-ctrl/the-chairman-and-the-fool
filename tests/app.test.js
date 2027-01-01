// Runs the whole app against an empty test database and the stand-ins.
// It deletes everything in TEST_DATABASE_URL, so never point it at the real database.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { PREMADE } from '../public/js/themes.js';
import pg from 'pg';
import sharp from 'sharp';
import { fakePlatforms } from './fake-platforms.js';

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run this';
const PORT = 8899;
const origin = `http://127.0.0.1:${PORT}`;
const TITLES = { a: 'Amber Skies', b: 'Broken Compass', c: 'Cinder Road', d: 'Driftwood', e: 'Evergreen Hearts', f: 'Falling Upward' };
const songs = Object.entries(TITLES).map(([key, title], i) => ({ key, title, artist: 'The Night Owls', seconds: 200 + i, isrc: `US${key}`, youtube: {} }));
songs.find((s) => s.key === 'd').youtube = { title: 'Driftwood (Live at the Harbour)', channel: 'Concert Clips' };
songs.push({ key: 'x', title: 'Cat video', artist: 'Cats', seconds: 20, spotify: false, youtube: { channel: 'Cats', category: '15' } });

const fake = fakePlatforms(songs);
let app;
let sql;
let p1;
let p2;
const key = randomBytes(32).toString('base64');

async function startApp() {
  app = spawn(process.execPath, [fileURLToPath(new URL('../server/index.js', import.meta.url))], {
    env: { ...process.env, ...fake.env(), SKIP_ENV_FILE: '1', DATABASE_URL: url, APP_KEY: key, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => { app.stdout.once('data', resolve); app.once('exit', () => reject(new Error('the app stopped'))); });
}
const stopApp = (signal = 'SIGTERM') => new Promise((resolve) => { app.once('exit', resolve); app.kill(signal); });

async function call(method, path, body, status = 200) {
  const response = await fetch(`${origin}/api${path}`, { method, headers: { origin, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}
async function until(check, what) {
  for (let i = 0; i < 100; i++) { const value = await check(); if (value) return value; await sleep(100); }
  throw new Error(`Waited too long for ${what}`);
}
async function connect(profile, platform) {
  const go = await fetch(`${origin}/connect/${platform}?profile=${profile}`, { redirect: 'manual' });
  const state = new URL(go.headers.get('location')).searchParams.get('state');
  const back = await fetch(`${origin}/callback/${platform}?code=abc&state=${state}`, { redirect: 'manual' });
  assert.match(back.headers.get('location'), /connected=/);
}
async function save(profile, platform, ids) {
  const job = await call('POST', `/profiles/${profile}/platforms/${platform}/save`, { ids }, 202);
  const done = await until(async () => { const j = await call('GET', `/jobs/${job.id}`); return j.finished && j; }, 'saving');
  assert.deepEqual(done.errors, []);
}
const find = async (profile, name) => (await call('GET', `/profiles/${profile}/playlists`)).find((p) => p.name === name);
const ended = (profile, id) => until(async () => {
  const t = await call('GET', `/profiles/${profile}/transfers/${id}`);
  return !['queued', 'running'].includes(t.status) && t;
}, `transfer ${id}`);
async function transfer(profile, body) {
  const { id } = await call('POST', `/profiles/${profile}/transfers`, { platform: 'youtube', destination: 'new', ...body }, 201);
  return ended(profile, id);
}
const copyOf = (t) => fake[t.to_platform_id].playlists.get(t.to_platform_playlist_id).items.map((i) => i.key).join('');

before(async () => {
  if (skip) return;
  sql = new pg.Client({ connectionString: url });
  await sql.connect();
  await sql.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await sql.query(readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8'));
  await fake.start();
  fake.add('spotify', 'mix', 'Road Mix', ['a', 'b', 'c', 'd', 'LOCAL', 'a']);
  fake.add('spotify', 'sync', 'Weekly', ['a', 'b', 'c']);
  fake.add('youtube', 'PLold', 'Old one', ['b']);
  fake.spotify.likes = ['e', 'f'];
  fake.youtube.likes = ['x', 'a'];
  await startApp();
});
after(async () => { if (!skip) { await stopApp(); fake.stop(); await sql.end(); } });

test('only this PC and the app itself can use it', { skip }, async () => {
  const bad = await fetch(`${origin}/api/profiles`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"name":"x"}' });
  assert.equal(bad.status, 403);
});

test('a database from before is updated when the app starts, and keeps its profiles', { skip }, async () => {
  await stopApp();
  await sql.query(`DROP TABLE profile_themes, themes, playlist_covers;
    ALTER TABLE transfers DROP COLUMN copy_cover, DROP COLUMN cover_status, DROP COLUMN cover_error;
    ALTER TABLE sync_rules DROP COLUMN copy_cover, DROP COLUMN cover_hash; ALTER TABLE profiles DROP CONSTRAINT profiles_slot_check;
    ALTER TABLE profiles ADD CHECK (slot BETWEEN 1 AND 3); INSERT INTO profiles (slot, name) VALUES (1, 'Kept')`);
  await startApp();
  await stopApp();
  await startApp(); // doing it twice is harmless
  const [kept] = (await call('GET', '/state')).profiles;
  assert.equal(kept.name, 'Kept');
  await call('DELETE', `/profiles/${kept.id}`);
});

test('profiles: six at most, with pictures', { skip }, async () => {
  p1 = (await call('POST', '/profiles', { name: 'One' }, 201)).id;
  p2 = (await call('POST', '/profiles', { name: 'Two' }, 201)).id;
  const p3 = (await call('POST', '/profiles', { name: 'Three' }, 201)).id;
  const more = [];
  for (const name of ['Four', 'Five', 'Six']) more.push((await call('POST', '/profiles', { name }, 201)).id);
  await call('POST', '/profiles', { name: 'Seven' }, 409);
  for (const id of more) await call('DELETE', `/profiles/${id}`);
  await call('DELETE', `/profiles/${p3}`);
  const put = await fetch(`${origin}/api/profiles/${p1}/picture`, { method: 'PUT', headers: { origin, 'content-type': 'image/png' }, body: Buffer.from('png') });
  assert.equal(put.status, 200);
  assert.equal(await (await fetch(`${origin}/api/profiles/${p1}/picture`)).text(), 'png');
});

test('connecting saves locked tokens, and saving keeps every song', { skip }, async () => {
  for (const [p, name] of [[p1, 'spotify'], [p1, 'youtube'], [p2, 'youtube']]) await connect(p, name);
  const { rows } = await sql.query('SELECT access_token_enc FROM connection_tokens');
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => !r.access_token_enc.toString('latin1').includes('token-')));
  await save(p1, 'spotify', ['mix', 'sync', 'likes']);
  await save(p1, 'youtube', ['LL', 'PLold']);
  const mix = await call('GET', `/profiles/${p1}/playlists/${(await find(p1, 'Road Mix')).id}`);
  assert.deepEqual(mix.songs.map((s) => s.title), ['Amber Skies', 'Broken Compass', 'Cinder Road', 'Driftwood', 'My file', 'Amber Skies']);
  assert.equal(mix.songs[0].artists, 'The Night Owls');
  assert.equal((await find(p1, 'Liked Music')).saved_songs, 1); // the cat video is left out
  const csv = await fetch(`${origin}/api/profiles/${p1}/playlists/${mix.id}/export.csv`);
  assert.match(await csv.text(), /1,Amber Skies,The Night Owls,Amber Skies,3:20,USA/);
  assert.match(csv.headers.get('content-disposition'), /Road Mix\.csv/);
});

test('a transfer keeps the order, and a fixed song goes to its own place', { skip }, async () => {
  const mix = await find(p1, 'Road Mix');
  const t = await transfer(p1, { playlistId: mix.id });
  assert.equal(t.status, 'done_with_errors');
  assert.equal(copyOf(t), 'abca');
  assert.deepEqual([t.added, t.no_match, t.skipped], [4, 1, 1]);
  const [fix] = await call('GET', `/profiles/${p1}/fixes`);
  assert.equal(fix.title, 'Driftwood');
  const { suggestions } = await call('GET', `/profiles/${p1}/fixes/${fix.item_id}`);
  assert.match(suggestions[0].title, /Driftwood/);
  const searched = await call('POST', `/profiles/${p1}/fixes/${fix.item_id}/search`, { text: 'driftwood live' });
  await call('POST', `/profiles/${p1}/fixes/${fix.item_id}/choose`, { trackId: searched.find((s) => /Driftwood/.test(s.title)).track_id });
  const fixed = await until(async () => { const x = await call('GET', `/profiles/${p1}/transfers/${t.id}`); return x.status === 'done' && x; }, 'the fixed song');
  assert.equal(copyOf(fixed), 'abcda');
});

test('inverted order, selected songs, and known songs need no new search', { skip }, async () => {
  const mix = await call('GET', `/profiles/${p1}/playlists/${(await find(p1, 'Road Mix')).id}`);
  const before = fake.youtube.searches;
  const t = await transfer(p1, { playlistId: mix.id, reversed: true, itemIds: mix.songs.slice(0, 4).map((s) => s.item_id) });
  assert.equal(copyOf(t), 'dcba');
  assert.equal(fake.youtube.searches, before);
  await call('POST', `/profiles/${p1}/transfers`, { platform: 'youtube', destination: 'new', playlistId: mix.id, itemIds: [999999] }, 409);
});

test('a left-out song can be tried again, with a pasted link', { skip }, async () => {
  await sql.query('DELETE FROM manual_matches');
  const t = await transfer(p1, { playlistId: (await find(p1, 'Road Mix')).id });
  assert.equal(copyOf(t), 'abca');
  const item = (await call('GET', `/profiles/${p1}/fixes`)).find((s) => s.transfer_id === t.id).item_id;
  await call('POST', `/profiles/${p1}/fixes/${item}/skip`);
  assert.deepEqual((await call('GET', `/profiles/${p1}/left-out`)).map((s) => s.title), ['Driftwood']);
  await call('POST', `/profiles/${p2}/left-out/${item}/retry`, null, 404);
  await call('POST', `/profiles/${p1}/left-out/${item}/retry`);
  assert.deepEqual(await call('GET', `/profiles/${p1}/left-out`), []);

  const before = fake.youtube.searches;
  const paste = (text, status) => call('POST', `/profiles/${p1}/fixes/${item}/search`, { text }, status);
  await paste('https://open.spotify.com/track/s-d', 400);
  await paste('https://youtu.be/y-nothing', 400);
  const list = await paste('https://music.youtube.com/watch?v=y-d&si=x');
  assert.equal(fake.youtube.searches, before);
  const [picked] = list; // the pasted song comes first
  await call('POST', `/profiles/${p1}/fixes/${item}/choose`, { trackId: picked.track_id });
  await until(async () => copyOf(t) === 'abcda', 'the song from the link');

  // A file from the person's computer is skipped by the app, and can be replaced the same way.
  const local = (await call('GET', `/profiles/${p1}/transfers/${t.id}`)).songs.find((s) => s.status === 'skipped');
  await call('POST', `/profiles/${p1}/left-out/${local.item_id}/retry`);
  const [song] = await call('POST', `/profiles/${p1}/fixes/${local.item_id}/search`, { text: 'https://youtu.be/y-e' });
  await call('POST', `/profiles/${p1}/fixes/${local.item_id}/choose`, { trackId: song.track_id });
  await until(async () => copyOf(t) === 'abcdea', 'the replaced file');
});

test('an existing playlist and likes get only the missing songs', { skip }, async () => {
  const weekly = await find(p1, 'Weekly');
  const t = await transfer(p1, { playlistId: weekly.id, destination: 'existing', toPlaylistId: (await find(p1, 'Old one')).id });
  assert.equal(copyOf(t), 'bac');
  await transfer(p1, { playlistId: weekly.id, destination: 'likes' });
  assert.deepEqual(fake.youtube.likes, ['b', 'c', 'x', 'a']);
});

test('themes: a premade one, or one of your own', { skip }, async () => {
  const mine = async (id = p1) => (await call('GET', '/state')).profiles.find((p) => p.id === id);
  assert.equal((await mine()).theme, 'red');
  await call('PUT', `/profiles/${p1}/theme`, { premade: 'poets' });
  await call('PUT', `/profiles/${p1}/theme`, { premade: 'nothing' }, 400);
  assert.equal((await mine()).theme, 'poets');
  const { colors } = PREMADE[2];
  const { id } = await call('POST', `/profiles/${p1}/themes`, { name: 'Mine', colors: { ...colors, extra: '#000000' } }, 201);
  assert.deepEqual((await mine()).theme_colors, colors);
  await call('POST', `/profiles/${p1}/themes`, { name: 'Bad', colors: { ...colors, bg: 'url(x)' } }, 400);
  await call('POST', `/profiles/${p1}/themes`, { name: 'Hidden text', colors: { ...colors, text: '#fefefe' } }, 400);
  await call('PATCH', `/profiles/${p1}/themes/${id}`, { name: 'Mine 2', colors: { ...colors, accent: '#123456' } });
  assert.equal((await mine()).theme_colors.accent, '#123456');
  // Another profile can neither use nor change it.
  await call('PUT', `/profiles/${p2}/theme`, { themeId: id }, 404);
  await call('PATCH', `/profiles/${p2}/themes/${id}`, { name: 'x', colors }, 404);
  await call('DELETE', `/profiles/${p2}/themes/${id}`, null, 404);
  assert.equal((await mine(p2)).theme, 'red');
  await call('DELETE', `/profiles/${p1}/themes/${id}`);
  const after = await mine();
  assert.deepEqual([after.theme, after.theme_id, after.theme_colors], ['poets', null, null]);
});

test('covers are saved, and copied when the person wants it', { skip }, async () => {
  const wide = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#336699' } }).png().toBuffer();
  fake.images.set('blue', wide);
  fake.spotify.playlists.get('mix').image = `${fake.url}/image/blue`;
  const mix = await find(p1, 'Road Mix');
  await call('POST', `/profiles/${p1}/playlists/${mix.id}/refresh`);
  const { cover_hash: hash } = await find(p1, 'Road Mix');
  assert.ok(hash);
  const saved = await fetch(`${origin}/api/profiles/${p1}/playlists/${mix.id}/cover`);
  assert.equal(saved.headers.get('content-type'), 'image/jpeg');
  const size = await sharp(Buffer.from(await saved.arrayBuffer())).metadata();
  assert.deepEqual([size.width, size.height, size.format], [640, 640, 'jpeg']);
  assert.equal((await fetch(`${origin}/api/profiles/${p2}/playlists/${mix.id}/cover`)).status, 404);

  const plain = await transfer(p1, { playlistId: mix.id });
  assert.equal(plain.cover_status, null);
  assert.ok(!fake.covers.has(plain.to_platform_playlist_id));
  const t = await transfer(p1, { playlistId: mix.id, copyCover: true });
  assert.equal(t.cover_status, 'copied');
  assert.equal((await sharp(fake.covers.get(t.to_platform_playlist_id)).metadata()).width, 640);

  // A channel that may not set covers still gets its songs, and the cover can be tried again.
  fake.noCovers = true;
  const refused = await transfer(p1, { playlistId: mix.id, copyCover: true });
  assert.deepEqual([refused.cover_status, copyOf(refused)], ['failed', copyOf(t)]);
  assert.match(refused.cover_error, /phone number/);
  fake.noCovers = false;
  await call('POST', `/profiles/${p1}/transfers/${refused.id}/cover`);
  await until(async () => (await ended(p1, refused.id)).cover_status === 'copied', 'the cover');
  assert.equal(copyOf(refused), copyOf(t));

  // The other way: Spotify, and a playlist that has a cover already.
  const old = await find(p1, 'Old one');
  assert.equal(fake.covers.size, 2);
  await sql.query('INSERT INTO playlist_covers (playlist_id, image, hash) SELECT $1, image, hash FROM playlist_covers WHERE playlist_id = $2 ON CONFLICT DO NOTHING', [old.id, mix.id]);
  const back = await transfer(p1, { playlistId: old.id, platform: 'spotify', copyCover: true });
  assert.equal(back.cover_status, 'copied');
  assert.equal((await sharp(fake.covers.get(back.to_platform_playlist_id)).metadata()).format, 'jpeg');

  await call('DELETE', `/profiles/${p1}/playlists/${back.to_playlist_id}`); // later tests look for the original by name

  // An account connected before covers existed needs a new sign-in first.
  await sql.query("UPDATE connections SET scopes = array_remove(scopes, 'ugc-image-upload')");
  assert.equal((await call('GET', `/profiles/${p1}/connections`)).find((c) => c.platform_id === 'spotify').can_set_cover, false);
  await call('POST', `/profiles/${p1}/transfers`, { platform: 'spotify', destination: 'new', playlistId: old.id, copyCover: true }, 400);
  fake.spotify.playlists.get('mix').image = undefined;
});

test('a sync sends the cover only when it changed', { skip }, async () => {
  const colour = (background) => sharp({ create: { width: 300, height: 300, channels: 3, background } }).jpeg().toBuffer();
  fake.images.set('one', await colour('#aa0000'));
  fake.add('spotify', 'pic', 'Pictured', ['a', 'b']);
  fake.spotify.playlists.get('pic').image = `${fake.url}/image/one`;
  await save(p1, 'spotify', ['pic']);
  const { id } = await call('POST', `/profiles/${p1}/syncs`, { platform: 'youtube', destination: 'playlist', playlistId: (await find(p1, 'Pictured')).id, frequency: 'daily', order: 'same', copyCover: true }, 201);
  const last = async () => (await sql.query('SELECT id, status, cover_status, to_playlist_id FROM transfers WHERE sync_rule_id = $1 ORDER BY id DESC LIMIT 1', [id])).rows[0];
  const run = async (expected) => {
    const before = (await last())?.id;
    if (before) await call('POST', `/profiles/${p1}/syncs/${id}/run`);
    await until(async () => { const t = await last(); return t && t.id !== before && t.status === 'done'; }, 'the sync');
    assert.equal((await last()).cover_status, expected);
  };
  await run('copied');
  await run('unchanged');
  fake.images.set('one', await colour('#00aa00'));
  await run('copied'); // replaces the cover that is there
  await call('DELETE', `/profiles/${p1}/syncs/${id}`);
  fake.spotify.playlists.delete('pic');
});

test('other profiles see and copy a playlist only while it is shared', { skip }, async () => {
  const weekly = await find(p1, 'Weekly');
  await call('GET', `/profiles/${p2}/playlists/${weekly.id}`, null, 404);
  await call('POST', `/profiles/${p2}/transfers`, { platform: 'youtube', destination: 'new', playlistId: weekly.id }, 404);
  await call('PATCH', `/profiles/${p2}/playlists/${weekly.id}`, { shared: true }, 404);
  await call('PATCH', `/profiles/${p1}/playlists/${weekly.id}`, { shared: true });
  assert.equal((await call('GET', `/profiles/${p2}/shared`))[0].owner_name, 'One');
  assert.equal(copyOf(await transfer(p2, { playlistId: weekly.id })), 'abc');
});

const runs = async (id) => (await sql.query('SELECT id, status FROM transfers WHERE sync_rule_id = $1 ORDER BY id', [id])).rows;
const syncRun = (id, n) => until(async () => { const r = await runs(id); return r.length === n && !['queued', 'running'].includes(r[n - 1].status) && r[n - 1]; }, `sync run ${n}`);

test('a sync follows the order, removes songs, and keeps what was added by hand', { skip }, async () => {
  const weekly = await find(p1, 'Weekly');
  const body = { playlistId: weekly.id, platform: 'youtube', destination: 'playlist', frequency: 'weekly', order: 'same', removeMissing: true, timeZone: 'America/Bogota' };
  const { id } = await call('POST', `/profiles/${p1}/syncs`, body, 201);
  await call('POST', `/profiles/${p1}/syncs`, body, 409);
  const first = await syncRun(id, 1);
  const copy = (await call('GET', `/profiles/${p1}/transfers/${first.id}`)).to_platform_playlist_id;
  assert.equal(fake.keys('youtube', copy), 'abc');

  fake.youtube.playlists.get(copy).items.push({ key: 'f', item: 'hand' });
  fake.spotify.playlists.get('sync').items = [...'cea'].map((k) => ({ key: k }));
  await call('POST', `/profiles/${p1}/syncs/${id}/run`);
  await syncRun(id, 2);
  assert.equal(fake.keys('youtube', copy), 'ceaf');

  await call('PATCH', `/profiles/${p1}/syncs/${id}`, { frequency: 'daily', order: 'inverted', removeMissing: true });
  await call('POST', `/profiles/${p1}/syncs/${id}/run`);
  await syncRun(id, 3);
  assert.equal(fake.keys('youtube', copy), 'aecf');

  // The copy was deleted on the platform, so the next run makes a new one.
  fake.youtube.playlists.delete(copy);
  await call('POST', `/profiles/${p1}/syncs/${id}/run`);
  const last = await call('GET', `/profiles/${p1}/transfers/${(await syncRun(id, 4)).id}`);
  assert.equal(copyOf(last), 'aec');
  const [sync] = await call('GET', `/profiles/${p1}/syncs`);
  assert.ok(new Date(sync.next_run_at) > new Date());
});

test('YouTube to Spotify, with a song that Spotify refuses', { skip }, async () => {
  fake.add('youtube', 'PLback', 'Back', ['a', 'b', 'c']);
  await save(p1, 'youtube', ['PLback']);
  fake.refuse.add('b');
  const t = await transfer(p1, { playlistId: (await find(p1, 'Back')).id, platform: 'spotify' });
  assert.equal(t.status, 'done_with_errors');
  assert.equal(copyOf(t), 'ac');
  fake.refuse.clear();
  await call('POST', `/profiles/${p1}/transfers/${t.id}/retry`);
  await until(async () => copyOf(t) === 'abc', 'the retried song');
});

test('a daily limit pauses a transfer, and closing the app loses nothing', { skip }, async () => {
  await sql.query('DELETE FROM song_links; DELETE FROM manual_matches');
  await sql.query("DELETE FROM platform_tracks t WHERE NOT EXISTS (SELECT 1 FROM playlist_items i WHERE i.track_id = t.id)");
  fake.youtube.searches = 0;
  fake.youtube.searchLimit = 2;
  const { id } = await call('POST', `/profiles/${p1}/transfers`, { platform: 'youtube', destination: 'new', playlistId: (await find(p1, 'Road Mix')).id }, 201);
  const paused = await ended(p1, id);
  assert.equal(paused.status, 'waiting_for_quota');
  assert.equal(copyOf(paused), 'ab'); // what was found before the limit is already there
  assert.match(paused.error, /daily limit/);

  await until(async () => (await sql.query("SELECT 1 FROM transfers WHERE status IN ('queued','running')")).rowCount === 0, 'other work');
  await stopApp('SIGKILL');
  // As if the app was killed right after sending "c" but before noting it.
  const video = await sql.query("SELECT id FROM platform_tracks WHERE platform_track_id = 'y-c'");
  const track = video.rows[0]?.id ?? (await sql.query("INSERT INTO platform_tracks (platform_id, platform_track_id, title, duration_ms, expires_at) VALUES ('youtube','y-c','Cinder Road',202000, now() + interval '9 days') RETURNING id")).rows[0].id;
  await sql.query("UPDATE transfer_items SET status = 'matched', to_track_id = $2, method = 'isrc', confidence = 1 WHERE transfer_id = $1 AND from_position = 2", [id, track]);
  await sql.query("UPDATE transfers SET status = 'running', resume_after = NULL WHERE id = $1", [id]);
  fake.youtube.playlists.get(paused.to_platform_playlist_id).items.push({ key: 'c', item: 'late' });
  fake.youtube.searchLimit = 100;
  await startApp();
  const t = await ended(p1, id);
  assert.equal(copyOf(t), 'abca');
});

test('an access token is renewed, and an ended sign-in pauses until the person signs in', { skip }, async () => {
  const before = fake.refreshes;
  fake.expired = fake.lastToken;
  const platform = fake.expired.includes('spotify') ? 'spotify' : 'youtube';
  const name = platform === 'spotify' ? 'Weekly' : 'Old one';
  const list = await find(p1, name);
  await call('POST', `/profiles/${p1}/playlists/${list.id}/refresh`);
  assert.equal(fake.refreshes, before + 1);

  fake.signInEnded = true;
  await sql.query("UPDATE connection_tokens SET access_expires_at = now() - interval '1 hour'");
  const { id } = await call('POST', `/profiles/${p1}/transfers`, { platform: 'youtube', destination: 'new', playlistId: (await find(p1, 'Weekly')).id }, 201);
  const waiting = await ended(p1, id);
  assert.equal(waiting.status, 'waiting_for_quota');
  assert.match(waiting.error, /Sign in to YouTube Music again/);
  fake.signInEnded = false;
  await connect(p1, 'youtube');
  const t = await until(async () => { const x = await call('GET', `/profiles/${p1}/transfers/${id}`); return x.status === 'done' && x; }, 'the transfer after signing in');
  assert.equal(copyOf(t), 'cea');
});

test('disconnecting deletes the saved copies', { skip }, async () => {
  await connect(p1, 'spotify');
  await call('DELETE', `/profiles/${p1}/connections/spotify`);
  assert.ok((await call('GET', `/profiles/${p1}/playlists`)).every((p) => p.platform !== 'Spotify'));
});
