// Asks for the keys, writes them to .env on this PC, and checks the database.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import pg from 'pg';

const file = fileURLToPath(new URL('../.env', import.meta.url));
const values = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();

async function ask(key, question, { check, optional }) {
  for (;;) {
    console.log(`\n${question}`);
    const hint = values[key] ? 'Press Enter to keep the saved one' : optional ? 'Press Enter to skip for now' : 'Paste it and press Enter';
    process.stdout.write(`${hint}: `);
    const { value, done } = await lines.next();
    if (done) { console.log('\nThe setup was stopped. Nothing was changed.'); process.exit(1); }
    // Neon can copy a whole command: psql 'postgresql://...'
    const answer = value.trim().replace(/^psql\s+/, '').replace(/^(['"])(.*)\1$/, '$2');
    if (!answer && values[key]) return;
    if (!answer && optional) { values[key] = ''; return; }
    const problem = await check(answer);
    if (!problem) { values[key] = answer; return; }
    console.log(`\n  ${problem}`);
  }
}

async function checkDatabase(url) {
  if (!/^postgres(ql)?:\/\/\S+$/.test(url)) return 'That does not look right. It should start with postgresql://';
  console.log('Checking the database...');
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000 });
  try {
    await client.connect();
    const { rows } = await client.query("SELECT to_regclass('public.transfer_items') IS NOT NULL AS ready");
    return rows[0].ready ? null : 'It connected, but the tables are missing. Check that the database in Neon is the one where you ran schema.sql.';
  } catch (error) {
    return `It could not connect: ${error.message}`;
  } finally {
    await client.end().catch(() => {});
  }
}

console.log('Setup for The Chairman & The Fool. The keys stay in a file named .env on this PC.');
await ask('DATABASE_URL', '1. Neon connection string', { check: checkDatabase });
await ask('SPOTIFY_CLIENT_ID', '2. Spotify Client ID', {
  optional: true, check: (v) => (/^[0-9a-f]{32}$/i.test(v) ? null : 'A Spotify Client ID has 32 letters and numbers.'),
});
await ask('GOOGLE_CLIENT_ID', '3. Google Client ID, for YouTube Music', {
  optional: true, check: (v) => (/\.apps\.googleusercontent\.com$/.test(v) ? null : 'A Google Client ID ends with .apps.googleusercontent.com'),
});
if (values.GOOGLE_CLIENT_ID) {
  await ask('GOOGLE_CLIENT_SECRET', '4. Google Client secret', {
    check: (v) => (/^\S{10,}$/.test(v) ? null : 'That looks too short.'),
  });
}
values.APP_KEY ||= randomBytes(32).toString('base64');
values.PORT ||= '8888';

const order = ['DATABASE_URL', 'SPOTIFY_CLIENT_ID', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'APP_KEY', 'PORT'];
writeFileSync(file, `# Never commit or share this file.\n${order.map((k) => `${k}='${values[k] ?? ''}'`).join('\n')}\n`, { mode: 0o600 });
console.log('\nDone. The keys are saved.');
input.close();
