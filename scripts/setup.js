// Asks for the keys, saves each one on this PC as soon as it works, and checks them.
// With --saved (from start.bat) it asks only for a key that is missing or does not work.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import pg from 'pg';

const savedOnly = process.argv.includes('--saved');
const file = process.env.SETUP_ENV_FILE || fileURLToPath(new URL('../.env', import.meta.url));
// A second copy outside the app's folder, for when a new copy of the app is downloaded.
const copy = process.env.SETUP_COPY_FILE
  || join(process.env.APPDATA || join(homedir(), '.config'), 'The Chairman and The Fool', 'keys.env');
const source = [file, copy].find((f) => existsSync(f));
const values = source ? parseEnv(readFileSync(source, 'utf8')) : {};
const spotifyUrl = process.env.SPOTIFY_ACCOUNTS_URL || 'https://accounts.spotify.com';
const googleUrl = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';

const KEYS = ['DATABASE_URL', 'SPOTIFY_CLIENT_ID', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'APP_KEY', 'PORT'];
function save() {
  // A key that was never answered is left out, so that it is asked for next time. A skipped one is empty.
  const text = `# Never commit or share this file.\n${Object.keys(values).sort((a, b) => KEYS.indexOf(a) - KEYS.indexOf(b))
    .map((k) => `${k}='${values[k]}'`).join('\n')}\n`;
  writeFileSync(file, text, { mode: 0o600 });
  try {
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, text, { mode: 0o600 });
  } catch (error) {
    console.log(`  The second copy of the keys could not be saved: ${error.message}`);
  }
}

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
async function read(hint) {
  process.stdout.write(`${hint}: `);
  const { value, done } = await lines.next();
  if (done) { console.log('\nThe setup was stopped. The keys that worked are saved.'); process.exit(1); }
  // Neon can copy a whole command: psql 'postgresql://...'
  return value.trim().replace(/^psql\s+/, '').replace(/^(['"])(.*)\1$/, '$2');
}

// A check returns null when the key works, or { problem, unsure }. Unsure means that the key could
// not be checked, such as without internet, so it is no reason to ask for it again.
async function ask(key, question, { check, optional, mustWork }) {
  const has = values[key] !== undefined && (values[key] !== '' || (optional && savedOnly));
  let tried = values[key];
  let failed = null;
  if (savedOnly && has) {
    if (!tried) return;
    failed = await check(tried);
    if (!failed || (failed.unsure && !mustWork)) return;
    console.log(`\n  The saved key did not work. ${failed.problem}`);
  }
  console.log(`\n${question}`);
  for (;;) {
    const hint = failed && tried ? (mustWork ? 'Paste a new one, or press Enter to try the same one again' : 'Paste a new one, or press Enter to use it anyway')
      : tried ? 'Press Enter to keep the saved one' : optional ? 'Press Enter to skip for now' : 'Paste it and press Enter';
    const answer = await read(hint);
    if (!answer && !tried) {
      if (!optional) continue;
      values[key] = '';
      return save();
    }
    if (!answer && failed && !mustWork) { values[key] = tried; return save(); }
    const candidate = answer || tried;
    const result = await check(candidate);
    if (!result || result.unsure) { values[key] = candidate; save(); }
    if (!result || (result.unsure && !mustWork)) return;
    console.log(`\n  ${result.problem}`);
    if (!result.format) { tried = candidate; failed = result; }
  }
}

const wrongFormat = (problem) => ({ problem, format: true });

async function checkDatabase(url) {
  if (!/^postgres(ql)?:\/\/\S+$/.test(url)) return wrongFormat('That does not look right. It should start with postgresql://');
  console.log('Checking the database...');
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000 });
  try {
    await client.connect();
    const { rows } = await client.query("SELECT to_regclass('public.transfer_items') IS NOT NULL AS ready");
    return rows[0].ready ? null : { problem: 'It connected, but the tables are missing. Check that the database in Neon is the one where you ran schema.sql.' };
  } catch (error) {
    // The database itself answers with a five-character code, such as 28P01 for a wrong password.
    const answered = /^[0-9A-Z]{5}$/.test(error.code ?? '') && error.severity;
    return { problem: `The database could not be opened: ${error.message}${answered ? '' : '. Check the internet connection too.'}`, unsure: !answered };
  } finally {
    await client.end().catch(() => {});
  }
}

// Asks the platform to renew a made-up sign-in. It refuses either way, and says whether it knows the ID.
async function refusal(url, body) {
  try {
    const response = await fetch(url, {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'check', ...body }),
    });
    const { error, error_description: text } = await response.json();
    return { error, text: text ?? '' };
  } catch {
    return { unsure: true };
  }
}

async function checkSpotify(id) {
  if (!/^[0-9a-f]{32}$/i.test(id)) return wrongFormat('A Spotify Client ID has 32 letters and numbers.');
  const { error, text, unsure } = await refusal(`${spotifyUrl}/api/token`, { client_id: id });
  if (unsure) return { problem: '', unsure };
  // An ID that exists can get "Invalid client secret", because the app uses none.
  return error === 'invalid_client' && /^invalid client$/i.test(text) ? { problem: 'Spotify does not know this Client ID.' } : null;
}

async function checkGoogleId(id) {
  if (!/\.apps\.googleusercontent\.com$/.test(id)) return wrongFormat('A Google Client ID ends with .apps.googleusercontent.com');
  const { error, text, unsure } = await refusal(googleUrl, { client_id: id, client_secret: 'check' });
  if (unsure) return { problem: '', unsure };
  return error === 'invalid_client' && /not found/i.test(text) ? { problem: 'Google does not know this Client ID.' } : null;
}

async function checkGoogleSecret(secret) {
  if (!/^\S{10,}$/.test(secret)) return wrongFormat('That looks too short.');
  const { error, unsure } = await refusal(googleUrl, { client_id: values.GOOGLE_CLIENT_ID, client_secret: secret });
  if (unsure) return { problem: '', unsure };
  return error === 'invalid_client' ? { problem: 'Google does not accept this secret for your Client ID.' } : null;
}

if (!savedOnly || !source) console.log('Setup for The Chairman & The Fool. The keys stay on this PC.');
else console.log('Checking the saved keys...');
await ask('DATABASE_URL', '1. Neon connection string', { check: checkDatabase, mustWork: true });
await ask('SPOTIFY_CLIENT_ID', '2. Spotify Client ID', { optional: true, check: checkSpotify });
await ask('GOOGLE_CLIENT_ID', '3. Google Client ID, for YouTube Music', { optional: true, check: checkGoogleId });
if (values.GOOGLE_CLIENT_ID) await ask('GOOGLE_CLIENT_SECRET', '4. Google Client secret', { check: checkGoogleSecret });
values.APP_KEY ||= randomBytes(32).toString('base64');
values.PORT ||= '8888';
save();
console.log('\nThe keys are saved.');
input.close();
