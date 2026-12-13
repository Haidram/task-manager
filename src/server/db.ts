import { env } from 'cloudflare:workers';
import schema from '../../migrations/0001_init.sql?raw';

let ready: Promise<void> | null = null;

/**
 * Returns the D1 database, creating tables on first use in this isolate.
 * The statements are idempotent (CREATE … IF NOT EXISTS), so this is safe
 * locally, in tests and in production.
 */
export async function db(): Promise<D1Database> {
  const database = env.DB;
  ready ??= (async () => {
    const statements = schema
      .replace(/--.*$/gm, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    await database.batch(statements.map((s) => database.prepare(s)));
  })().catch((err) => {
    ready = null;
    throw err;
  });
  await ready;
  return database;
}

export const now = () => Date.now();
