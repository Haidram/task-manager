import { env } from 'cloudflare:workers';

/** Migration files, applied in name order. Every statement must be idempotent (CREATE … IF NOT EXISTS). */
const files = import.meta.glob<string>('../../migrations/*.sql', { query: '?raw', import: 'default', eager: true });

export const MIGRATIONS = Object.entries(files)
  .map(([path, sql]) => ({ name: path.slice(path.lastIndexOf('/') + 1), sql }))
  .sort((a, b) => a.name.localeCompare(b.name));

/** Same bookkeeping table as `cf d1 migrations apply` / `wrangler d1 migrations apply`, so both agree on what ran. */
const BOOKKEEPING = `CREATE TABLE IF NOT EXISTS d1_migrations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

export function splitStatements(sql: string): string[] {
  return sql
    .replace(/--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Apply migrations not yet recorded in d1_migrations. Costs one batched read when nothing is pending. */
export async function migrate(database: D1Database): Promise<string[]> {
  const [, rows] = await database.batch<{ name: string }>([database.prepare(BOOKKEEPING), database.prepare('SELECT name FROM d1_migrations')]);
  const done = new Set(rows?.results.map((r) => r.name));
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.name)) continue;
    await database.batch([
      ...splitStatements(m.sql).map((s) => database.prepare(s)),
      database.prepare('INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)').bind(m.name),
    ]);
    applied.push(m.name);
  }
  return applied;
}

let ready: Promise<void> | null = null;

/** Returns the D1 database, applying pending migrations once per isolate. */
export async function db(): Promise<D1Database> {
  const database = env.DB;
  ready ??= migrate(database)
    .then(() => undefined)
    .catch((err) => {
      ready = null;
      throw err;
    });
  await ready;
  return database;
}

export const now = () => Date.now();
