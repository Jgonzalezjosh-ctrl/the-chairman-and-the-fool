// The web version: one shared password, and two running copies that never do the same work.
// Like app.test.js, it deletes everything in TEST_DATABASE_URL.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { fakePlatforms } from './fake-platforms.js';

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run this';
const site = 'https://music.example';
const PASSWORD = 'correct horse battery';
const WEB = 8896;
const PC = 8895;
const fake = fakePlatforms([...'abcdefghij'].map((key, i) => ({ key, title: `${['Amber', 'Broken', 'Cinder', 'Drift', 'Evergreen', 'Falling', 'Glass', 'Harbour', 'Iron', 'Juniper'][i]} Song`, artist: 'The Night Owls', seconds: 200 + i, isrc: `US${i}`, youtube: {} })));
const secrets = { APP_KEY: randomBytes(32).toString('base64'), DATABASE_URL: url, SKIP_ENV_FILE: '1' };
const apps = [];
let sql;
let cookie;

function start(env) {
  const app = spawn(process.execPath, [fileURLToPath(new URL('../server/index.js', import.meta.url))], { env: { ...process.env, ...fake.env(), ...secrets, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  app.stderr.on('data', (d) => { errors += d; });
  return new Promise((resolve, reject) => {
    app.stdout.once('data', () => { apps.push(app); resolve(app); });
    app.once('exit', () => reject(new Error(errors)));
  });
}
const stop = (app) => new Promise((resolve) => { if (app.exitCode != null) resolve(); else { app.once('exit', resolve); app.kill(); } });

// Like a browser behind Render: the address is the public one.
function visit(method, path, { body, headers = {}, port = WEB } = {}) {
  const host = port === WEB ? 'music.example' : `127.0.0.1:${port}`;
  const origin = port === WEB ? site : `http://${host}`;
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host, origin, 'content-type': 'application/json', ...(cookie && port === WEB ? { cookie } : {}), ...headers } }, async (res) => {
      let text = '';
      for await (const part of res) text += part;
      let data = null;
      try { data = JSON.parse(text); } catch { /* a page */ }
      resolve({ status: res.statusCode, headers: res.headers, text, data });
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

before(async () => {
  if (skip) return;
  sql = new pg.Client({ connectionString: url });
  await sql.connect();
  await sql.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await sql.query(readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8'));
  await fake.start();
  fake.add('spotify', 'mix', 'Mix', [...'abcdefghij']);
});
after(async () => { if (!skip) { await Promise.all(apps.map(stop)); fake.stop(); await sql.end(); } });

test('the web version does not start without a good password', { skip }, async () => {
  await assert.rejects(start({ PORT: String(WEB), APP_URL: site }), /APP_PASSWORD/);
  await assert.rejects(start({ PORT: String(WEB), APP_URL: site, APP_PASSWORD: 'short' }), /APP_PASSWORD/);
});

test('nothing opens without the password', { skip }, async () => {
  await start({ PORT: String(WEB), APP_URL: `${site}/`, APP_PASSWORD: `'${PASSWORD}'` });
  assert.equal((await visit('GET', '/health', { headers: { host: 'anything' } })).text, 'ok');
  for (const path of ['/', '/index.html', '/js/app.js', '/connect/spotify?profile=1', '/callback/spotify?code=x']) {
    const page = await visit('GET', path);
    assert.deepEqual([page.status, page.headers.location], [302, '/login'], path);
  }
  for (const path of ['/api/state', '/API/state', '//api/state']) assert.ok([302, 401].includes((await visit('GET', path)).status), path);
  assert.match((await visit('GET', '/login')).text, /password/);
  assert.equal((await visit('GET', '/', { headers: { host: 'other.example' } })).status, 403);

  const wrong = await visit('POST', '/login', { body: { password: 'nope' } });
  assert.deepEqual([wrong.status, wrong.headers['set-cookie']], [401, undefined]);
  assert.equal((await visit('POST', '/login', { body: { password: PASSWORD }, headers: { origin: 'https://evil.example' } })).status, 403);

  const right = await visit('POST', '/login', { body: { password: PASSWORD } });
  assert.equal(right.status, 200);
  assert.match(right.headers['set-cookie'][0], /^__Host-session=\S+; Path=\/; HttpOnly; Secure; SameSite=Lax/);
  const good = right.headers['set-cookie'][0].split(';')[0];
  const [end, signature] = good.split('=')[1].split('.');
  for (const bad of [`${Number(end) + 1}.${signature}`, `${end}.x`, end, '']) {
    assert.equal((await visit('GET', '/api/state', { headers: { cookie: `__Host-session=${bad}` } })).status, 401, bad);
  }
  cookie = good;
  const state = await visit('GET', '/api/state');
  assert.equal(state.data.isWeb, true);
});

test('platforms send people back to the web address', { skip }, async () => {
  const { id } = (await visit('POST', '/api/profiles', { body: { name: 'One' } })).data;
  for (const platform of ['spotify', 'youtube']) {
    const go = new URL((await visit('GET', `/connect/${platform}?profile=${id}`)).headers.location);
    assert.equal(go.searchParams.get('redirect_uri'), `${site}/callback/${platform}`);
    const back = await visit('GET', `/callback/${platform}?code=x&state=${go.searchParams.get('state')}`);
    assert.match(back.headers.location, /connected=/);
  }
});

test('with the app open on the web and on the PC, each song is sent once', { skip }, async () => {
  await start({ PORT: String(PC), APP_URL: '', RENDER_EXTERNAL_URL: '' });
  const { id } = (await visit('GET', '/api/state', { port: PC })).data.profiles[0]; // no password on the PC
  await visit('POST', `/api/profiles/${id}/platforms/spotify/save`, { body: { ids: ['mix'] } });
  let list = [];
  for (let i = 0; i < 50 && !list.length; i++) { await sleep(100); list = (await visit('GET', `/api/profiles/${id}/playlists`)).data; }
  const body = { platform: 'youtube', destination: 'new', playlistId: list[0].id };
  const made = await Promise.all([WEB, PC, WEB, PC].map((port) => visit('POST', `/api/profiles/${id}/transfers`, { body, port })));
  const ids = made.map((m) => m.data.id);
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    const { rows } = await sql.query("SELECT 1 FROM transfers WHERE status NOT IN ('done')");
    if (!rows.length) break;
  }
  for (const t of ids) {
    const transfer = (await visit('GET', `/api/profiles/${id}/transfers/${t}`)).data;
    assert.equal(transfer.status, 'done');
    assert.equal(fake.keys('youtube', transfer.to_platform_playlist_id), 'abcdefghij');
  }
});

test('a copy that holds the work keeps the other one out, and hands over when it closes', { skip }, async () => {
  await sql.query("UPDATE app_worker SET holder = 'another copy', held_until = now() + interval '1 hour'");
  const { id } = (await visit('GET', '/api/state')).data.profiles[0];
  const [playlist] = (await visit('GET', `/api/profiles/${id}/playlists`)).data.filter((p) => p.platform === 'Spotify');
  const { data } = await visit('POST', `/api/profiles/${id}/transfers`, { body: { platform: 'youtube', destination: 'new', playlistId: playlist.id } });
  await sleep(700);
  assert.equal((await visit('GET', `/api/profiles/${id}/transfers/${data.id}`)).data.status, 'queued');
  await sql.query('UPDATE app_worker SET held_until = now()');
  const closing = Date.now();
  await Promise.all(apps.map(stop));
  assert.ok(Date.now() - closing < 5000);
  await start({ PORT: String(WEB), APP_URL: site, APP_PASSWORD: PASSWORD });
  let transfer;
  for (let i = 0; i < 50 && transfer?.status !== 'done'; i++) { await sleep(100); transfer = (await visit('GET', `/api/profiles/${id}/transfers/${data.id}`)).data; } // the old cookie still works
  assert.equal(transfer.status, 'done');
});
