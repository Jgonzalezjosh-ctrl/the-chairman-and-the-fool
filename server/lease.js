import { randomUUID } from 'node:crypto';
import { db } from './db.js';

// The app can be open on the PC and on the web with the same database. Whoever holds the lease
// does the work. The lease ends by itself, so a copy that crashed never blocks the other one.
const me = randomUUID();
let until = 0;

export async function takeLease() {
  const asked = Date.now();
  const row = await db.one('take_lease', me);
  until = row ? asked + 80_000 : 0; // a little less than in the database, to be safe
  return Boolean(row);
}
export const holdsLease = () => Date.now() < until;
export const dropLease = () => { until = 0; };
export async function releaseLease() {
  dropLease();
  await db.rows('release_lease', me);
}
