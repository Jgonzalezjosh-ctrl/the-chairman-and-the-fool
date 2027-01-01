import { setTimeout as sleep } from 'node:timers/promises';
import { db, isDatabaseDown } from './db.js';
import { AppError, PauseError, PlatformError } from './errors.js';
import { config } from './config.js';
import { dropLease, releaseLease, takeLease } from './lease.js';
import { dailyCleanup } from './library.js';
import { runTransfer, startSync } from './transfers.js';

// Runs transfers and due syncs. Between jobs it leaves the database alone, because Neon's free
// plan counts the hours that the database is awake.
const AT_ONCE = 3;
const DAY = 24 * 60 * 60_000;
const SOON = 5 * 60_000;

const active = new Set();
const syncWait = new Map(); // sync -> {until, message} after a start that did not work
let nextAt = 0;
let cleanedAt = 0;
let busy = false;
let again = false;
let stopping = false;

export const syncProblem = (id) => syncWait.get(id)?.message ?? null;
export const forgetSyncProblem = (id) => syncWait.delete(id);

export function startWorker() {
  // Comparing clock times also works after the PC has been asleep.
  setInterval(() => { if (Date.now() >= nextAt) wake(); }, 15_000).unref();
  setInterval(() => {
    if (!busy && !active.size) return;
    takeLease().catch((error) => console.error('The lease was not renewed:', error.message));
  }, 30_000).unref();
  // Render's free plan puts the app to sleep after 15 minutes without visits. While there is work
  // left, the app visits itself, and then it may sleep.
  if (config.isWeb) {
    setInterval(() => { if (busy || active.size) fetch(`${config.origin}/health`).catch(() => {}); }, 5 * 60_000).unref();
  }
  return wake();
}

// Before the app closes: stop after the current song, so that another copy can continue.
export async function stopWorker() {
  stopping = true;
  dropLease();
  for (let i = 0; i < 80 && (busy || active.size); i++) await sleep(100);
  await releaseLease();
}

export async function wake() {
  if (stopping) return;
  if (busy) { again = true; return; }
  busy = true;
  again = false;
  try {
    if (!await takeLease()) { nextAt = Date.now() + 60_000; return; } // the other copy is working
    do {
      again = false;
      await pass();
    } while (again && !stopping);
    if (!active.size) await releaseLease();
  } catch (error) {
    console.error('The app will try again in a minute:', error.message);
    nextAt = Date.now() + 60_000;
  } finally {
    busy = false;
  }
  if (again) wake(); // something new came in while the lease was being given back
}

async function pass() {
  if (!active.size) await db.rows('requeue_interrupted_transfers');
  if (Date.now() - cleanedAt > DAY) {
    cleanedAt = Date.now();
    await dailyCleanup();
  }

  for (const sync of await db.rows('syncs_due_now')) {
    if (syncWait.get(sync.id)?.until > Date.now()) continue;
    try {
      await startSync(sync.id);
      syncWait.delete(sync.id);
    } catch (error) {
      if (isDatabaseDown(error)) throw error;
      console.error(`Sync ${sync.id} did not start:`, error.message);
      const clear = [AppError, PauseError, PlatformError].some((type) => error instanceof type);
      syncWait.set(sync.id, {
        until: error instanceof PauseError ? error.resumeAt.getTime() : Date.now() + 60 * 60_000,
        message: clear ? error.message : 'Something unexpected went wrong. The app will try again in an hour.',
      });
    }
  }

  for (const transfer of await db.rows('transfers_ready_to_continue')) {
    if (active.size >= AT_ONCE) break;
    if (active.has(transfer.id)) continue;
    active.add(transfer.id);
    runTransfer(transfer.id)
      .catch((error) => console.error(`Transfer ${transfer.id} was interrupted:`, error.message))
      .finally(() => { active.delete(transfer.id); wake(); });
  }

  const { at } = await db.one('next_work_at');
  const due = at ? at.getTime() : Infinity;
  nextAt = Math.min(Math.max(due, Date.now() + SOON), cleanedAt + DAY);
  if (due > Date.now()) nextAt = Math.min(nextAt, due);
}
