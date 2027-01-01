import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config, missingSettings } from './config.js';
import { db, isDatabaseDown, pool } from './db.js';
import { PlatformError } from './errors.js';
import { api, pages } from './routes.js';
import { startWorker } from './worker.js';

const missing = missingSettings();
if (missing.length) {
  console.error(`The app is not set up yet (${missing.join(', ')}). Run "npm run setup" first.`);
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');

// The app has no password, so it answers only this PC, and only its own pages.
app.use((req, res, next) => {
  if (req.headers.host === `localhost:${config.port}`) return res.redirect(config.origin + req.originalUrl);
  if (req.headers.host !== `127.0.0.1:${config.port}`) return res.status(403).send('Forbidden');
  const changes = !['GET', 'HEAD'].includes(req.method);
  if (changes && req.headers.origin !== config.origin) return res.status(403).send('Forbidden');
  res.set({
    'content-security-policy': "default-src 'self'; img-src 'self' https: data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
  });
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use('/api', api);
app.use(pages);
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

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

const server = app.listen(config.port, '127.0.0.1', async (error) => {
  if (error) {
    console.error(error.code === 'EADDRINUSE'
      ? `The app is already running. Open ${config.origin}` : error.message);
    process.exit(1);
  }
  try {
    await db.rows('list_profiles');
  } catch (problem) {
    console.error(problem.code === '42P01'
      ? 'The database has no tables yet. Run database/schema.sql in Neon\'s SQL Editor first.'
      : `The database could not be opened: ${problem.message}`);
    process.exit(1);
  }
  console.log(`The Chairman & The Fool is running at ${config.origin}\nKeep this window open. Close it to stop the app.`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    execFile('rundll32', ['url.dll,FileProtocolHandler', config.origin]);
  }
  startWorker();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close();
    pool.end().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
