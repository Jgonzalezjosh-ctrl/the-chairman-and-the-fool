import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from './config.js';
import { AppError } from './errors.js';

// One shared password for the web version. The cookie holds only an end date and a signature, so
// people stay signed in when the app restarts. Changing the password signs everyone out.
const COOKIE = '__Host-session';
const DAYS = 30;
const hash = (text) => createHash('sha256').update(text).digest();
const sign = (text) => createHmac('sha256', Buffer.from(config.appKey, 'base64'))
  .update(`session:${hash(config.password).toString('hex')}:${text}`).digest('base64url');
const same = (a, b) => timingSafeEqual(hash(a), hash(b));

export function isSignedIn(req) {
  if (!config.password) return true;
  const cookie = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const [end, signature] = (cookie ?? '').split('.');
  return Boolean(signature) && same(signature, sign(end)) && Number(end) > Date.now();
}

const setCookie = (res, value, seconds) => res.append('set-cookie',
  `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`);

// Tries are checked one after another, a second apart, so guessing is hopeless.
let line = Promise.resolve();
let waiting = 0;
export async function signIn(req, res) {
  if (waiting >= 10) throw new AppError('Too many tries at once. Wait a moment and try again.', 429);
  waiting++;
  const turn = line.then(async () => {
    const right = same(String(req.body?.password ?? ''), config.password);
    if (!right) await sleep(1000);
    return right;
  });
  line = turn;
  try {
    if (!await turn) throw new AppError('That is not the password.', 401);
  } finally {
    waiting--;
  }
  const end = String(Date.now() + DAYS * 24 * 60 * 60_000);
  setCookie(res, `${end}.${sign(end)}`, DAYS * 24 * 60 * 60);
  res.json({});
}
export function signOut(req, res) {
  setCookie(res, '', 0);
  res.json({});
}
