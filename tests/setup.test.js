import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'TEST_DATABASE_URL is not set';
const script = fileURLToPath(new URL('../scripts/setup.js', import.meta.url));
const SPOTIFY = 'a'.repeat(32);
const GOOGLE = '1-good.apps.googleusercontent.com';
const SECRET = 'good-secret-1';
const dir = mkdtempSync(join(tmpdir(), 'setup-'));
const file = join(dir, '.env');
const copy = join(dir, 'copy', 'keys.env');
let server, origin, known;

before(async () => {
  if (skip) return;
  const sql = new pg.Client({ connectionString: url });
  await sql.connect();
  await sql.query('CREATE TABLE IF NOT EXISTS public.transfer_items (id bigint)');
  await sql.end();
  known = { spotify: SPOTIFY, secret: SECRET };
  server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const sent = new URLSearchParams(body);
    let error = ['invalid_grant', 'Bad Request'];
    if (req.url === '/google') {
      if (sent.get('client_id') !== GOOGLE) error = ['invalid_client', 'The OAuth client was not found.'];
      else if (sent.get('client_secret') !== known.secret) error = ['invalid_client', 'Unauthorized'];
    } else if (sent.get('client_id') !== known.spotify) error = ['invalid_client', 'Invalid client'];
    res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: error[0], error_description: error[1] }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); rmSync(dir, { recursive: true }); });

async function run(args, answers, env = {}) {
  const child = spawn(process.execPath, [script, ...args], { env: {
    ...process.env, SETUP_ENV_FILE: file, SETUP_COPY_FILE: copy, SPOTIFY_ACCOUNTS_URL: origin, GOOGLE_TOKEN_URL: `${origin}/google`, ...env,
  } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.stdin.end(answers.map((a) => `${a}\n`).join(''));
  const code = await new Promise((done) => child.on('close', done));
  return { code, out, saved: parseEnv(readFileSync(file, 'utf8')) };
}
const asked = (out) => [...out.matchAll(/^(\d)\. /gm)].map((m) => Number(m[1]));

test('each key is saved when it works, and only the rest are asked for next time', { skip }, async () => {
  let r = await run(['--saved'], [`psql '${url}'`, SPOTIFY]); // closed before the Google ID
  assert.equal(r.code, 1);
  assert.deepEqual([r.saved.DATABASE_URL, r.saved.SPOTIFY_CLIENT_ID, r.saved.GOOGLE_CLIENT_ID], [url, SPOTIFY, undefined]);
  r = await run(['--saved'], ['2-bad.apps.googleusercontent.com', GOOGLE, 'wrong-secret', SECRET]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(asked(r.out), [3, 4]);
  assert.match(r.out, /Google does not know this Client ID/);
  assert.match(r.out, /does not accept this secret/);
  assert.equal(r.saved.GOOGLE_CLIENT_SECRET, SECRET);
  assert.ok(!r.out.includes(SECRET));
  if (process.platform !== 'win32') assert.equal(statSync(copy).mode & 0o777, 0o600);
});

test('saved keys are used without a question, also in a new folder and without internet', { skip }, async () => {
  const before = parseEnv(readFileSync(file, 'utf8'));
  rmSync(file);
  let r = await run(['--saved'], []);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(asked(r.out), []);
  assert.deepEqual(r.saved, before); // the APP_KEY too, or the connected accounts would be lost
  r = await run(['--saved'], [], { SPOTIFY_ACCOUNTS_URL: 'http://127.0.0.1:1', GOOGLE_TOKEN_URL: 'http://127.0.0.1:1' });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(asked(r.out), []);
});

test('only a saved key that fails is asked for again', { skip }, async () => {
  known = { spotify: 'b'.repeat(32), secret: SECRET };
  let r = await run(['--saved'], ['']); // Enter uses it anyway
  assert.deepEqual([r.code, asked(r.out), r.saved.SPOTIFY_CLIENT_ID], [0, [2], SPOTIFY]);
  r = await run(['--saved'], ['b'.repeat(32)]);
  assert.deepEqual([r.code, asked(r.out), r.saved.SPOTIFY_CLIENT_ID], [0, [2], 'b'.repeat(32)]);
  known.secret = 'good-secret-2';
  r = await run(['--saved'], ['good-secret-2']);
  assert.deepEqual([r.code, asked(r.out), r.saved.GOOGLE_CLIENT_SECRET], [0, [4], 'good-secret-2']);
});

test('changing the keys asks for all, and Enter keeps or skips', { skip }, async () => {
  const r = await run([], ['', '', '', '']);
  assert.deepEqual([r.code, asked(r.out)], [0, [1, 2, 3, 4]]);
  rmSync(file); rmSync(copy);
  const first = await run(['--saved'], [url, '', '']);
  assert.deepEqual([first.code, first.saved.SPOTIFY_CLIENT_ID], [0, '']);
  assert.deepEqual(asked((await run(['--saved'], [])).out), []); // a skipped key is not asked for at every start
});

test('a database that cannot be reached is asked about, and the saved address is kept', { skip }, async () => {
  const bad = 'postgres://postgres@127.0.0.1:1/t';
  let r = await run([], [bad]);
  assert.deepEqual([r.code, r.saved.DATABASE_URL], [1, bad]);
  r = await run(['--saved'], ['', url]);
  assert.deepEqual([r.code, asked(r.out), r.saved.DATABASE_URL], [0, [1], url]);
});
