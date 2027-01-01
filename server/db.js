import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { config } from './config.js';

// Our ids are small, so plain numbers are safe and easier to compare.
pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1700, Number);

// Every query lives in database/queries and starts with a "-- name:" line.
const folder = new URL('../database/queries/', import.meta.url);
export const queries = new Map();
for (const file of readdirSync(folder).filter((f) => f.endsWith('.sql'))) {
  const parts = readFileSync(new URL(file, folder), 'utf8').split(/^-- name:[ \t]*(\w+)[ \t]*\r?$/m);
  for (let i = 1; i < parts.length; i += 2) {
    if (queries.has(parts[i])) throw new Error(`Two queries are named ${parts[i]}`);
    queries.set(parts[i], parts[i + 1].trim());
  }
}

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 5,
  // Let go of idle connections quickly, so that Neon can sleep and stay inside its free hours.
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 20_000,
});
pool.on('error', (error) => console.error('Database connection closed:', error.message));

async function execute(client, name, values) {
  const text = queries.get(name);
  if (!text) throw new Error(`There is no query named ${name}`);
  return (await client.query(text, values)).rows;
}

const wrap = (client) => ({
  rows: (name, ...values) => execute(client, name, values),
  one: async (name, ...values) => (await execute(client, name, values))[0],
});

export const db = wrap(pool);

// Runs the work in one transaction: all of it is saved, or none of it.
export async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(wrap(client));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// True when the connection was lost, as opposed to a mistake in a query.
export const isDatabaseDown = (error) => /^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|08|57P)/.test(error?.code ?? '')
  || /connection terminated|timeout exceeded when trying to connect|connection timeout/i.test(error?.message ?? '');
