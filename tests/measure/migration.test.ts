import { env } from 'cloudflare:workers';
import { writeFileSync } from 'node:fs';
import { afterAll, expect, test } from 'vitest';
import { db, MIGRATIONS, splitStatements } from '../../src/server/db';
import { loadUserData, saveChangesDetailed, validateChanges } from '../../src/server/userdata';
import { measuredD1 } from './d1';

/**
 * Measured one-off cost of the pending production migrations on a real local D1 (workerd), with synthetic data.
 * Scales linearly with rows, so per-task figures are reported. Run with `npm run measure`.
 *
 * A. Normalised tables already hold the tasks (0004/0005 applied earlier): cost of 0006 + 0007.
 * B. Production still on 0003 (tasks only in the legacy user_tasks JSON): cost of 0004–0007, then each user's
 *    one-time lazy move into the tables on their first load after the deploy.
 */
const { d1, raw, measure, mf } = await measuredD1();
(env as unknown as { DB: D1Database }).DB = d1;
const out: Record<string, unknown> = {};
const DAY = 86_400_000;
const NOW = Date.now();
const USERS = 10;
const PER_USER = 150;

function synthetic(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${String(i).padStart(5, '0')}`, seq: i + 1, title: `Task number ${i} with a typical title`, description: i % 3 ? '' : 'Some notes. '.repeat(4),
    status: i % 3 === 0 ? 'done' : 'todo', priority: 'medium', type: 'one_time', categoryId: null, assigneeId: 'me', creatorId: 'me', startAt: null,
    // Two thirds have a deadline, a third are completed: the partial indexes skip the rest.
    dueAt: i % 3 === 2 ? null : NOW + ((i % 30) - 10) * DAY, allDay: false, reminderMinutes: null, recurrence: null, dependsOn: [],
    subtasks: Array.from({ length: i % 3 }, (_, j) => ({ id: `s${j}`, title: `Step ${j}`, done: false, completedAt: null })),
    plannedFor: null, estimateMin: null, position: i, createdAt: NOW - (i % 60) * DAY, updatedAt: NOW - (i % 60) * DAY,
    completedAt: i % 3 === 0 ? NOW - (i % 30) * DAY : null, deletedAt: null, completions: [], source: null,
  }));
}
const users = Array.from({ length: USERS }, (_, i) => `mu${i}`);
const exec = (sql: string) => Promise.all(splitStatements(sql).map((s) => raw.prepare(s).run()));
async function apply(names: string[]) {
  const per: Record<string, { read: number; written: number }> = {};
  for (const name of names) {
    const m = MIGRATIONS.find((x) => x.name === name);
    if (!m) throw new Error(name);
    const cost = await measure(async () => {
      for (const s of splitStatements(m.sql)) await d1.prepare(s).run();
    });
    per[name] = { read: cost.read, written: cost.written };
  }
  return per;
}

test('migration costs', async () => {
  // ----- A: data in the normalised tables, 0006 + 0007 pending -----
  await db();
  for (const u of users) await raw.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, 0)').bind(u, `${u}@x.test`, u).run();
  for (const u of users) {
    const c = validateChanges({ state: { seq: 0 }, upserts: synthetic(PER_USER) });
    if (typeof c === 'string') throw new Error(c);
    await saveChangesDetailed(u, c);
  }
  await exec(`DROP INDEX tasks_user_created; DROP INDEX tasks_user_completed; DROP INDEX tasks_user_due;
    DROP TABLE task_tombstones; DROP TABLE sync_state; DELETE FROM d1_migrations WHERE name IN ('0006_analytics_indexes.sql', '0007_sync.sql')`);
  const counts = (await raw.prepare(`SELECT COUNT(*) AS tasks, SUM(completed_at IS NOT NULL) AS completed, SUM(due_at IS NOT NULL) AS due FROM tasks`).first()) as Record<string, number>;
  const a = await apply(['0006_analytics_indexes.sql', '0007_sync.sql']);
  const tasks = Number(counts.tasks);
  const total = Object.values(a).reduce((s, x) => ({ read: s.read + x.read, written: s.written + x.written }), { read: 0, written: 0 });
  out.normalised = {
    tasks,
    users: USERS,
    completedShare: Number(counts.completed) / tasks,
    dueShare: Number(counts.due) / tasks,
    perMigration: a,
    total,
    perTask: { read: +(total.read / tasks).toFixed(2), written: +(total.written / tasks).toFixed(2) },
  };
  expect(total.written).toBeGreaterThan(0);

  // ----- B: legacy JSON only (production on 0003) -----
  const legacyUser = 'legacy0';
  await exec(`DROP TABLE IF EXISTS task_events; DROP TABLE IF EXISTS task_occurrences; DROP TABLE IF EXISTS subtasks; DROP TABLE IF EXISTS task_dependencies;
    DROP TABLE IF EXISTS tasks; DROP TABLE IF EXISTS categories; DROP TABLE IF EXISTS user_preferences; DROP TABLE IF EXISTS sync_state; DROP TABLE IF EXISTS task_tombstones;
    DELETE FROM user_state; DELETE FROM d1_migrations WHERE name >= '0004'`);
  await raw.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, 0)').bind(legacyUser, 'l@x.test', 'l').run();
  for (const t of synthetic(PER_USER)) await raw.prepare('INSERT INTO user_tasks (user_id, id, data, updated_at) VALUES (?, ?, ?, 0)').bind(legacyUser, t.id, JSON.stringify(t)).run();
  await raw.prepare('INSERT INTO user_state (user_id, data, updated_at) VALUES (?, ?, 0)').bind(legacyUser, JSON.stringify({ seq: PER_USER, members: [], notifications: [] })).run();
  const b = await apply(['0004_app_data.sql', '0005_history.sql', '0006_analytics_indexes.sql', '0007_sync.sql']);
  const firstLoad = await measure(() => loadUserData(legacyUser));
  out.legacy = {
    migrations: b,
    firstLoadPerUser: { tasks: PER_USER, read: firstLoad.read, written: firstLoad.written, queries: firstLoad.queries },
  };
}, 300_000);

afterAll(async () => {
  writeFileSync(new URL('./results-migration.json', import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
  await mf.dispose();
});
