import { setTimeout as sleep } from 'node:timers/promises';
import { PauseError, PlatformError } from '../errors.js';

const LONGEST_WAIT = 30; // seconds
const minutesFromNow = (m) => new Date(Date.now() + m * 60_000);

// YouTube's daily limits start again at midnight in California.
export function nextPacificMidnight(now = new Date()) {
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  // Walk forward by quarter hours, so that clock changes need no special care.
  let t = Math.ceil((now.getTime() + 1) / 900_000) * 900_000;
  for (;; t += 900_000) {
    const p = Object.fromEntries(clock.formatToParts(t).map((x) => [x.type, x.value]));
    if (Number(p.hour) === 0 && Number(p.minute) === 0) return new Date(t + 60_000);
  }
}

const DAILY = new Set(['quotaExceeded', 'dailyLimitExceeded', 'dailyLimitExceededUnreg']);
const BUSY = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);

// One request to a platform. Waits out short limits, and throws PauseError for long ones.
export async function request(platformName, url, { method = 'GET', headers = {}, query, body, type } = {}) {
  const target = new URL(url);
  for (const [k, v] of Object.entries(query ?? {})) if (v != null) target.searchParams.set(k, v);
  const options = { method, headers: { ...headers } };
  if (body instanceof URLSearchParams) options.body = body;
  else if (type) { // sent as it is, such as a picture
    options.body = body;
    options.headers['content-type'] = type;
  } else if (body) {
    options.body = JSON.stringify(body);
    options.headers['content-type'] = 'application/json';
  }

  for (let attempt = 1; ; attempt++) {
    let response;
    let text;
    try {
      response = await fetch(target, { ...options, signal: AbortSignal.timeout(30_000) });
      text = await response.text();
    } catch {
      // A POST may have arrived even though the answer did not, so only the others are repeated.
      if (method !== 'POST' && attempt < 3) { await sleep(attempt * 1000); continue; }
      throw new PauseError(`${platformName} could not be reached. The app will try again.`, minutesFromNow(5));
    }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* some answers are not JSON */ }
    if (response.ok) return data;

    const reason = data?.error?.errors?.[0]?.reason ?? (typeof data?.error === 'string' ? data.error : undefined);
    const message = data?.error?.message ?? data?.error_description ?? `status ${response.status}`;
    if (DAILY.has(reason) || (response.status === 429 && /per day/i.test(message))) {
      throw new PauseError(`${platformName}'s daily limit is used up.`, nextPacificMidnight());
    }
    if (response.status === 429 || BUSY.has(reason)) {
      const wait = Number(response.headers.get('retry-after')) || attempt * 2;
      if (wait > LONGEST_WAIT || attempt >= 4) {
        throw new PauseError(`${platformName} asked the app to slow down.`,
          new Date(Date.now() + Math.max(wait, 300) * 1000));
      }
      await sleep(wait * 1000);
      continue;
    }
    if (response.status >= 500) {
      if (method !== 'POST' && attempt < 4) { await sleep(attempt * 1000); continue; }
      throw new PauseError(`${platformName} has a problem right now. The app will try again.`, minutesFromNow(5));
    }
    throw new PlatformError(`${platformName}: ${message}`, response.status, reason);
  }
}
