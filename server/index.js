import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { isSignedIn, signIn, signOut } from './auth.js';
import { config, missingSettings } from './config.js';
import { db, isDatabaseDown, pool } from './db.js';
import { PlatformError } from './errors.js';
import { api, pages } from './routes.js';
import { startWorker, stopWorker } from './worker.js';

const migrations = new URL('../database/migrations/', import.meta.url);
const missing = missingSettings();
if (missing.length) {
  console.error(`The app is not set up yet (${missing.join(', ')}). ${process.env.RENDER ? 'Add them under Environment in Render.' : 'Run "npm run setup" first.'}`);
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');

// Render checks this address, and the two-hourly wake-up opens it. It says nothing about anyone.
app.get('/health', (req, res) => res.send('ok'));

// On the PC there is no password, so the app answers only this PC. It always answers only its own pages.
app.use((req, res, next) => {
  if (!config.isWeb && req.headers.host === `localhost:${config.port}`) return res.redirect(config.origin + req.originalUrl);
  if (req.headers.host !== new URL(config.origin).host) return res.status(403).send('Forbidden');
  const changes = !['GET', 'HEAD'].includes(req.method);
  if (changes && req.headers.origin !== config.origin) return res.status(403).send('Forbidden');
  res.set({
    'content-security-policy': "default-src 'self'; img-src 'self' https: data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
  });
  if (config.isWeb) res.set('strict-transport-security', 'max-age=31536000');
  next();
});

const file = (path) => fileURLToPath(new URL(`../public/${path}`, import.meta.url));
if (config.isWeb) {
  for (const path of ['css/app.css', 'icon.svg', 'js/login.js', 'js/last-theme.js']) app.get(`/${path}`, (req, res) => res.sendFile(file(path)));
  app.get('/login', (req, res) => (isSignedIn(req) ? res.redirect('/') : res.sendFile(file('login.html'))));
  app.post('/login', express.json({ limit: '2kb' }), signIn);
  app.post('/logout', signOut);
  app.use((req, res, next) => {
    if (isSignedIn(req)) return next();
    if (req.path.startsWith('/api')) return res.status(401).json({ error: 'Please sign in again.' });
    res.redirect('/login');
  });
}
app.use(express.json({ limit: '2mb' }));
app.use('/api', api);
app.use(pages);
app.use(express.static(file('')));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  let status = error.status ?? 500;
  let message = error.status || error.resumeAt ? error.message : 'Something unexpected went wrong.';
  if (error.resumeAt) status = 503;
  if (error.type === 'entity.too.large') message = 'This file is too large.';
  if (isDatabaseDown(error)) { status = 503; message = 'The database could not be reached. Check the internet connection and try again.'; }
  if (status >= 500) console.error(`${req.method} ${req.path}:`, error.message);
  // A platform's own status, such as 401, is not about this app.
  if (error instanceof PlatformError) status = 502;
  res.status(status).json({ error: message });
});

const server = app.listen(config.port, config.isWeb ? '0.0.0.0' : '127.0.0.1', async (error) => {
  if (error) {
    console.error(error.code === 'EADDRINUSE'
      ? `The app is already running. Open ${config.origin}` : error.message);
    process.exit(1);
  }
  try {
    await db.rows('check_tables');
    for (const name of readdirSync(migrations).sort()) await pool.query(readFileSync(new URL(name, migrations), 'utf8'));
  } catch (problem) {
    console.error(problem.code === '42P01'
      ? 'The database has no tables yet. Run database/schema.sql in Neon\'s SQL Editor first.'
      : `The database could not be opened: ${problem.message}`);
    process.exit(1);
  }
  console.log(`The Chairman & The Fool is running at ${config.origin}${config.isWeb ? '' : '\nKeep this window open. Close it to stop the app.'}`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    execFile('rundll32', ['url.dll,FileProtocolHandler', config.origin]);
  }
  startWorker();
});

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(0), 12_000).unref();
    server.close();
    await stopWorker().catch((error) => console.error('Closing:', error.message));
    await pool.end().catch(() => {});
    process.exit(0);
  });
}
