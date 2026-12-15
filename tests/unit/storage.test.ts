import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, test } from 'vitest';
import { makeSeed } from '../../src/app/lib/seed';
import type { Task } from '../../src/app/lib/types';
import { deleteUser } from '../../src/server/auth';
import { db, MIGRATIONS, migrate, splitStatements } from '../../src/server/db';
import { loadUserData, saveChanges, validateChanges } from '../../src/server/userdata';
import { createD1 } from './stubs/d1';

const { d1, sqlite, rowsWritten } = createD1();
(env as unknown as { DB: D1Database }).DB = d1;

const count = (table: string, userId: string) => Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(userId) as { n: number }).n);
const addUser = (id: string) => sqlite.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, 0)').run(id, `${id}@example.com`, id);

function seed() {
  const s = makeSeed({ id: 'me', name: 'Ada', email: 'ada@example.com', title: 'Lead' }, Date.UTC(2026, 11, 15, 12));
  const { tasks, ...state } = s;
  return { tasks, state };
}

async function save(userId: string, body: Parameters<typeof validateChanges>[0]) {
  const changes = validateChanges(body);
  if (typeof changes === 'string') throw new Error(changes);
  return saveChanges(userId, changes);
}

const byId = (list: unknown[]) => [...(list as Task[])].sort((a, b) => a.id.localeCompare(b.id));

beforeAll(async () => {
  await db();
  for (const u of ['u-a', 'u-b', 'u-legacy', 'u-gone', 'u-write']) addUser(u);
});

describe('migrations', () => {
  test('are recorded like the cf/wrangler CLI and not re-applied', async () => {
    const names = (sqlite.prepare('SELECT name FROM d1_migrations ORDER BY id').all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(MIGRATIONS.map((m) => m.name));
    expect(names).toContain('0004_app_data.sql');
    expect(await migrate(d1)).toEqual([]);
  });

  test('upgrade a database created by the previous runtime schema without losing data', async () => {
    const old = createD1();
    for (const m of MIGRATIONS.filter((x) => x.name < '0004')) for (const s of splitStatements(m.sql)) old.sqlite.exec(s);
    old.sqlite.exec("INSERT INTO users (id, email, name, created_at) VALUES ('x', 'x@example.com', 'X', 0)");
    old.sqlite.exec(`INSERT INTO mail_accounts (id, user_id, provider, email, access_token, expires_at, created_at) VALUES ('m', 'x', 'google', 'x@example.com', 'enc', 0, 0)`);
    expect(await migrate(old.d1)).toEqual(MIGRATIONS.map((m) => m.name));
    expect(old.sqlite.prepare('SELECT COUNT(*) AS n FROM mail_accounts').get()).toEqual(expect.objectContaining({ n: 1 }));
    expect(old.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'tasks'").get()).toBeTruthy();
  });
});

describe('workspace storage', () => {
  test('tasks, subtasks, dependencies, categories and preferences round-trip exactly', async () => {
    const { tasks, state } = seed();
    expect(await loadUserData('u-a')).toEqual({ exists: false, state: null, tasks: [] });
    await save('u-a', { state, upserts: tasks });

    expect(count('tasks', 'u-a')).toBe(tasks.length);
    expect(count('subtasks', 'u-a')).toBe(tasks.reduce((n, t) => n + t.subtasks.length, 0));
    expect(count('task_dependencies', 'u-a')).toBe(tasks.reduce((n, t) => n + t.dependsOn.length, 0));
    expect(count('categories', 'u-a')).toBe(state.categories.length);

    const loaded = await loadUserData('u-a');
    expect(loaded.exists).toBe(true);
    expect(byId(loaded.tasks)).toEqual(byId(tasks));
    expect(loaded.state).toEqual(state);
  });

  test('edits update only what changed; removed subtasks and dependencies go away', async () => {
    const { tasks } = seed();
    const t = tasks.find((x) => x.subtasks.length >= 3 && x.dependsOn.length === 0) as Task;
    const before = rowsWritten();
    await save('u-a', { upserts: [t] });
    expect(rowsWritten() - before).toBe(0);

    const other = tasks.find((x) => x.id !== t.id) as Task;
    const edited: Task = {
      ...t,
      title: 'Renamed',
      subtasks: [{ ...t.subtasks[2], title: 'Moved first' } as Task['subtasks'][number], t.subtasks[0] as Task['subtasks'][number]],
      dependsOn: [other.id],
      recurrence: { freq: 'weekly', interval: 2, byWeekday: [1, 4] },
      futureField: { nested: true },
    } as Task;
    await save('u-a', { upserts: [edited] });
    const reloaded = (await loadUserData('u-a')).tasks.find((x) => x.id === t.id);
    expect(reloaded).toEqual(edited);
  });

  test('deleting a task removes its subtasks and dependencies', async () => {
    const { tasks } = seed();
    const t = tasks.find((x) => x.subtasks.length > 0) as Task;
    await save('u-a', { deletes: [t.id] });
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM subtasks WHERE user_id = ? AND task_id = ?').get('u-a', t.id)).toEqual(expect.objectContaining({ n: 0 }));
    expect((await loadUserData('u-a')).tasks.some((x) => x.id === t.id)).toBe(false);
  });

  test('preferences and categories are updated in place', async () => {
    const { state } = seed();
    const next = { ...state, settings: { ...state.settings, theme: 'light', weekStart: 0, notify: { ...state.settings.notify, browser: true } }, categories: state.categories.slice(1) };
    await save('u-a', { state: next });
    const loaded = await loadUserData('u-a');
    expect(loaded.state?.settings).toEqual(next.settings);
    expect(loaded.state?.categories).toEqual(next.categories);
    expect(count('categories', 'u-a')).toBe(state.categories.length - 1);
  });

  test('invalid values fall back to defaults instead of failing the save', async () => {
    await save('u-write', {
      state: { settings: { theme: 'neon', dailyCapacityMin: 99999 }, categories: [{ id: 'c', name: 'C', color: 'plaid' }, { id: '../bad' }] },
      upserts: [{ id: 't1', status: 'weird', plannedFor: 'tomorrow', subtasks: [{ title: 'no id' }, { id: 'dup' }, { id: 'dup' }], dependsOn: ['t1', 't1', 'x'] }],
    });
    const loaded = await loadUserData('u-write');
    const t = loaded.tasks[0] as unknown as Task;
    expect(t.status).toBe('todo');
    expect(t.plannedFor).toBeNull();
    expect(t.subtasks.map((s) => s.id)).toEqual(['s0', 'dup', 'dup_2']);
    expect(t.dependsOn).toEqual(['x']);
    expect(loaded.state?.settings).toMatchObject({ theme: 'dark', dailyCapacityMin: 360 });
    expect(loaded.state?.categories).toEqual([{ id: 'c', name: 'C', color: 'gray' }]);
  });
});

describe('data isolation', () => {
  test('one user cannot read or change another user’s tasks', async () => {
    const { tasks, state } = seed();
    await save('u-b', { state, upserts: [{ ...(tasks[0] as Task), title: 'B’s copy' }] });
    const aBefore = await loadUserData('u-a');
    // Same task id, different owner: B's write touches only B's row.
    expect(aBefore.tasks.find((t) => t.id === tasks[0]?.id)?.title).not.toBe('B’s copy');
    // B deleting ids that exist for A deletes nothing of A's.
    await save('u-b', { deletes: [tasks[0]?.id as string, ...aBefore.tasks.map((t) => t.id as string)] });
    expect((await loadUserData('u-a')).tasks).toHaveLength(aBefore.tasks.length);
    expect((await loadUserData('u-b')).tasks).toHaveLength(0);
  });
});

describe('legacy JSON storage', () => {
  test('is migrated into the tables on first load, keeping the original rows', async () => {
    const { tasks, state } = seed();
    const insert = sqlite.prepare('INSERT INTO user_tasks (user_id, id, data, updated_at) VALUES (?, ?, ?, 0)');
    for (const t of tasks) insert.run('u-legacy', t.id, JSON.stringify(t));
    insert.run('u-legacy', 'broken', '{not json');
    sqlite.prepare('INSERT INTO user_state (user_id, data, updated_at) VALUES (?, ?, 0)').run('u-legacy', JSON.stringify(state));

    const loaded = await loadUserData('u-legacy');
    expect(loaded.exists).toBe(true);
    expect(byId(loaded.tasks)).toEqual(byId(tasks));
    expect(loaded.state).toEqual(state);
    expect(count('user_tasks', 'u-legacy')).toBe(tasks.length + 1);
    expect(count('user_preferences', 'u-legacy')).toBe(1);
    // The remainder in user_state no longer duplicates settings and categories.
    const meta = JSON.parse((sqlite.prepare('SELECT data FROM user_state WHERE user_id = ?').get('u-legacy') as { data: string }).data);
    expect(meta.settings).toBeUndefined();
    expect(meta.categories).toBeUndefined();
    expect(meta.members).toEqual(state.members);
  });
});

describe('account deletion', () => {
  test('removes every row that belongs to the user', async () => {
    const { tasks, state } = seed();
    await save('u-gone', { state, upserts: tasks });
    await deleteUser('u-gone');
    for (const table of ['tasks', 'subtasks', 'task_dependencies', 'categories', 'user_preferences', 'user_state', 'sessions']) expect(count(table, 'u-gone')).toBe(0);
  });
});
