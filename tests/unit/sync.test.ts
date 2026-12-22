import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { deleteUser } from '../../src/server/auth';
import { encrypt } from '../../src/server/crypto';
import { db } from '../../src/server/db';
import { type AccountRow, Budget, syncAccount } from '../../src/server/mail';
import { cancelUndone, type TaskEvent } from '../../src/server/history';
import { runMaintenance, TOMBSTONE_RETENTION_MS } from '../../src/server/maintenance';
import { softRateLimit } from '../../src/server/ratelimit';
import { readChanges, readPage, saveChangesDetailed, validateChanges } from '../../src/server/userdata';
import { createD1 } from './stubs/d1';

const { d1, sqlite, rowsWritten } = createD1();
(env as unknown as { DB: D1Database }).DB = d1;

const DAY = 86_400_000;
function task(id: string, over: Record<string, unknown> = {}) {
  const t = 1_700_000_000_000;
  return {
    id, seq: 1, title: id, description: '', status: 'todo', priority: 'medium', type: 'one_time', categoryId: null, assigneeId: 'me',
    creatorId: 'me', startAt: null, dueAt: null, allDay: false, reminderMinutes: null, recurrence: null, dependsOn: [], subtasks: [],
    plannedFor: null, estimateMin: null, position: 0, createdAt: t, updatedAt: t, completedAt: null, deletedAt: null, completions: [], source: null,
    ...over,
  };
}
async function save(userId: string, body: Record<string, unknown>) {
  const c = validateChanges(body);
  if (typeof c === 'string') throw new Error(c);
  const r = await saveChangesDetailed(userId, c);
  if (r.error) throw new Error(r.error);
  return r;
}
const version = (u: string) => (sqlite.prepare('SELECT version, task_count FROM sync_state WHERE user_id = ?').get(u) ?? { version: 0, task_count: 0 }) as { version: number; task_count: number };

beforeAll(async () => {
  await db();
  for (const u of ['s1', 's2', 's3', 's4', 'gone']) sqlite.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, 0)').run(u, `${u}@example.com`, u);
  for (const u of ['s1', 's2', 's3', 's4', 'gone']) await save(u, { state: { seq: 0 }, upserts: [task(`${u}-a`), task(`${u}-b`, { subtasks: [{ id: 'x', title: 'x', done: false, completedAt: null }] })] });
});

describe('sync versions', () => {
  test('each save that changes something gets the next version; an identical save writes nothing', async () => {
    const v0 = version('s1').version;
    const r = await save('s1', { upserts: [task('s1-a', { title: 'Renamed', updatedAt: 1_700_000_000_500 })] });
    expect(r).toMatchObject({ version: v0 + 1, bumped: true, conflicts: [] });
    const before = rowsWritten();
    const same = await save('s1', { upserts: [task('s1-a', { title: 'Renamed', updatedAt: 1_700_000_000_500 })] });
    expect(same).toMatchObject({ version: v0 + 1, bumped: false });
    expect(rowsWritten() - before).toBe(0);
  });

  test('incremental reads return only what changed, including subtask-only edits and deletions', async () => {
    const since = version('s2').version;
    expect(await readChanges('s2', since)).toEqual({ unchanged: true, version: since });
    // Only the subtask changes: the task row itself is identical.
    await save('s2', { upserts: [task('s2-b', { subtasks: [{ id: 'x', title: 'x', done: true, completedAt: 5 }] })] });
    await save('s2', { deletes: ['s2-a'] });
    const c = await readChanges('s2', since);
    if (!('tasks' in c)) throw new Error('expected changes');
    expect(c.tasks.map((t) => t.id)).toEqual(['s2-b']);
    expect((c.tasks[0]?.subtasks as { done: boolean }[] | undefined)?.[0]?.done).toBe(true);
    expect(c.deleted).toEqual(['s2-a']);
    expect(c.version).toBe(since + 2);
    expect(c.versions['s2-b']).toBe(since + 1);
    expect(await readChanges('s2', c.version)).toEqual({ unchanged: true, version: c.version });
    // Re-creating the task (undoing the permanent delete) clears its deletion record.
    await save('s2', { upserts: [task('s2-a')] });
    const back = await readChanges('s2', since);
    if (!('tasks' in back)) throw new Error('expected changes');
    expect(back.deleted).toEqual([]);
    expect(back.tasks.map((t) => t.id).sort()).toEqual(['s2-a', 's2-b']);
  });

  test("other users' changes never appear", async () => {
    const since = version('s3').version;
    await save('s4', { upserts: [task('s4-new')] });
    expect(await readChanges('s3', since)).toMatchObject({ unchanged: true });
  });
});

describe('conflicts', () => {
  test('an edit based on an old version loses to a newer edit and gets the server copy back; a newer one wins', async () => {
    const base = version('s3').version;
    // Device A saves first.
    await save('s3', { upserts: [task('s3-a', { title: 'From A', updatedAt: 2_000 })], bases: { 's3-a': base } });
    // Device B edited earlier (older updatedAt), still based on the old version.
    const late = await save('s3', { upserts: [task('s3-a', { title: 'From B', updatedAt: 1_500 })], bases: { 's3-a': base } });
    expect(late.conflicts).toHaveLength(1);
    expect(late.conflicts[0]?.task.title).toBe('From A');
    expect(late.bumped).toBe(false);
    // Device C edited after A: its edit is newer, so it wins.
    const newer = await save('s3', { upserts: [task('s3-a', { title: 'From C', updatedAt: 3_000 })], bases: { 's3-a': base } });
    expect(newer.conflicts).toEqual([]);
    const page = await readPage('s3', null);
    expect(page.tasks.find((t) => t.id === 's3-a')?.title).toBe('From C');
  });

  test('without a base (older clients) the last write wins, as before', async () => {
    await save('s3', { upserts: [task('s3-b', { title: 'Old client', updatedAt: 1 })] });
    expect((await readPage('s3', null)).tasks.find((t) => t.id === 's3-b')?.title).toBe('Old client');
  });

  test('simultaneous edits from the same base: the later updatedAt wins whichever arrives first', async () => {
    await save('s3', { upserts: [task('s3-sim')] });
    const base = version('s3').version;
    await save('s3', { upserts: [task('s3-sim', { title: 'Later', updatedAt: 9_000 })], bases: { 's3-sim': base } });
    const early = await save('s3', { upserts: [task('s3-sim', { title: 'Earlier', updatedAt: 8_000 })], bases: { 's3-sim': base } });
    expect(early.conflicts.map((c) => c.task.title)).toEqual(['Later']);
  });
});

describe('offline deletion', () => {
  const ids = () => (sqlite.prepare("SELECT id FROM tasks WHERE user_id = 's3'").all() as { id: string }[]).map((r) => r.id);
  const tomb = (id: string) => sqlite.prepare("SELECT 1 FROM task_tombstones WHERE user_id = 's3' AND id = ?").get(id);

  test("a stale offline edit doesn't resurrect a task permanently deleted on another device", async () => {
    await save('s3', { upserts: [task('s3-del')] });
    const base = version('s3').version;
    await save('s3', { deletes: ['s3-del'] }); // device A
    const before = rowsWritten();
    const b = await save('s3', { upserts: [task('s3-del', { title: 'Edited offline', updatedAt: 9e12 })], bases: { 's3-del': base } }); // device B
    expect(b).toMatchObject({ gone: ['s3-del'], bumped: false });
    expect(rowsWritten() - before).toBe(0);
    expect(ids()).not.toContain('s3-del');
    expect(tomb('s3-del')).toBeTruthy();
  });

  test('undo on the deleting device (no base) restores the task and clears its tombstone', async () => {
    await save('s3', { upserts: [task('s3-undo')] });
    await save('s3', { deletes: ['s3-undo'] });
    const r = await save('s3', { upserts: [task('s3-undo')] });
    expect(r.gone).toEqual([]);
    expect(ids()).toContain('s3-undo');
    expect(tomb('s3-undo')).toBeFalsy();
  });

  test('trash and restore are ordinary edits, unaffected', async () => {
    await save('s3', { upserts: [task('s3-tr')] });
    const base = version('s3').version;
    await save('s3', { upserts: [task('s3-tr', { deletedAt: 5_000, updatedAt: 5_000 })], bases: { 's3-tr': base } });
    const r = await save('s3', { upserts: [task('s3-tr', { deletedAt: null, updatedAt: 6_000 })], bases: { 's3-tr': version('s3').version } });
    expect(r).toMatchObject({ gone: [], conflicts: [], bumped: true });
  });

  test('a device reconnecting after the tombstone expired still cannot resurrect the task', async () => {
    await save('s3', { upserts: [task('s3-exp')] });
    const base = version('s3').version;
    await save('s3', { deletes: ['s3-exp'] });
    sqlite.prepare("DELETE FROM task_tombstones WHERE user_id = 's3' AND id = 's3-exp'").run();
    const r = await save('s3', { upserts: [task('s3-exp', { updatedAt: 9e12 })], bases: { 's3-exp': base } });
    expect(r.gone).toEqual(['s3-exp']);
    expect(ids()).not.toContain('s3-exp');
  });

  test("another account's task id with a base is refused, and never touches the other account", async () => {
    const r = await save('s3', { upserts: [task('s1-b', { title: 'Wrong account' })], bases: { 's1-b': 1 } });
    expect(r.gone).toEqual(['s1-b']);
    expect((await readPage('s1', null)).tasks.find((t) => t.id === 's1-b')?.title).toBe('s1-b');
  });
});

describe('paging and counters', () => {
  test('a full sync pages through every task in id order', async () => {
    await save('s4', { upserts: ['p1', 'p2', 'p3', 'p4'].map((id) => task(`s4-${id}`)) });
    const seen: string[] = [];
    let after: string | null = null;
    let pages = 0;
    do {
      const page = await readPage('s4', after, 2);
      seen.push(...page.tasks.map((t) => t.id as string));
      if (pages === 0) expect(page.state).toBeTruthy();
      else expect(page.state).toBeUndefined();
      after = page.next;
      pages++;
    } while (after);
    expect(seen).toEqual([...seen].sort());
    expect(new Set(seen).size).toBe(7);
    expect(version('s4').task_count).toBe(7);
  });

  test('the task limit uses the counter, and repairs it with an exact count near the limit', async () => {
    sqlite.prepare('UPDATE sync_state SET task_count = 10000 WHERE user_id = ?').run('s4');
    await save('s4', { upserts: [task('s4-near')] });
    expect(version('s4').task_count).toBe(8);
  });
});

describe('maintenance', () => {
  test('purging old trash records tombstones and versions; old tombstones are pruned and force a full sync', async () => {
    const t = Date.now();
    await save('s1', { upserts: [task('s1-old', { deletedAt: t - 40 * DAY })] });
    const since = version('s1').version;
    const count = version('s1').task_count;
    await runMaintenance(t);
    const c = await readChanges('s1', since);
    if (!('deleted' in c)) throw new Error('expected changes');
    expect(c.deleted).toEqual(['s1-old']);
    expect(version('s1').task_count).toBe(count - 1);
    const pruned = await runMaintenance(t + TOMBSTONE_RETENTION_MS + DAY);
    expect(pruned.tombstones).toBeGreaterThanOrEqual(1);
    expect(await readChanges('s1', since)).toMatchObject({ reset: true });
  });
});

describe('account deletion', () => {
  test('removes every row in every table that refers to the user', async () => {
    sqlite.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES ('state:gone', 0, 1)").run();
    await save('gone', { deletes: ['gone-a'] });
    await deleteUser('gone');
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
    for (const { name } of tables) {
      const cols = (sqlite.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name);
      if (cols.includes('user_id')) expect([name, (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${name} WHERE user_id = 'gone'`).get() as { n: number }).n]).toEqual([name, 0]);
    }
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM users WHERE id = 'gone'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE '%:gone'").get()).toEqual({ n: 0 });
  });
});

describe('cheap paths', () => {
  test('undo cancellation pairs each new event with at most one stored event', () => {
    const e = (type: TaskEvent['type'], inv: TaskEvent['type'], from: string, to: string): TaskEvent => ({ task_id: 't', type, inv, at: 9, from, to });
    const recent = [{ at: 1, task_id: 't', type: 'status', from_value: 'todo', to_value: 'in_progress' }];
    const r = cancelUndone([e('status', 'status', 'in_progress', 'todo'), e('status', 'status', 'in_progress', 'todo')], recent);
    expect(r.cancel).toHaveLength(1);
    expect(r.keep).toHaveLength(1);
  });

  test('saves under the soft limit cost no rate-limit writes', async () => {
    const before = rowsWritten();
    for (let i = 0; i < 10; i++) expect(await softRateLimit('state:cheap', 600, 600_000)).toBe(0);
    expect(rowsWritten() - before).toBe(0);
  });

  test('validation rejects malformed bases and ignores bases for tasks not in the request', () => {
    expect(validateChanges({ upserts: [], bases: [] as unknown as Record<string, number> })).toBe('bases must be an object.');
    const ok = validateChanges({ upserts: [task('a')], bases: { a: 3, b: 4, c: -1 } });
    expect(typeof ok !== 'string' && ok.bases).toEqual({ a: 3 });
  });
});

describe('history retention', () => {
  test('history older than 400 days is deleted for each group of users within a week, using the primary key', async () => {
    const { HISTORY_RETENTION_MS } = await import('../../src/server/maintenance');
    const t = Date.now();
    const old = t - HISTORY_RETENTION_MS - DAY;
    for (const u of ['s1', 's2', 's3', 's4']) {
      sqlite.prepare("INSERT INTO task_events (user_id, at, task_id, type) VALUES (?, ?, 'x', 'completed')").run(u, old);
      sqlite.prepare("INSERT INTO task_events (user_id, at, task_id, type) VALUES (?, ?, 'x', 'completed')").run(u, t - DAY);
      sqlite.prepare("INSERT INTO task_occurrences (user_id, series_id, occurrence_at, task_id, completed_at) VALUES (?, 'x', ?, 'x', ?)").run(u, old, old);
    }
    for (let day = 0; day < 7; day++) await runMaintenance(t + day * DAY);
    const count = (sql: string) => (sqlite.prepare(sql).get(old) as { n: number }).n;
    expect(count("SELECT COUNT(*) AS n FROM task_events WHERE at <= ? AND user_id IN ('s1','s2','s3','s4')")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM task_occurrences WHERE completed_at <= ? AND user_id IN ('s1','s2','s3','s4')")).toBe(0);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM task_events WHERE task_id = 'x' AND at > ?").get(old) as { n: number }).n).toBeGreaterThanOrEqual(4);
    const plan = (sqlite.prepare("EXPLAIN QUERY PLAN DELETE FROM task_events WHERE user_id IN (SELECT id FROM users WHERE unicode(substr(id, -1)) % 7 = 1) AND at < 5").all() as { detail: string }[]).map((r) => r.detail).join(' ');
    expect(plan).toMatch(/SEARCH task_events USING PRIMARY KEY \(user_id=\? AND at<\?\)/);
  });
});

describe('mailbox sync', () => {
  afterEach(() => vi.unstubAllGlobals());
  const listed = Array.from({ length: 25 }, (_, i) => ({ id: `gm${String(i).padStart(2, '0')}` }));
  function gmail() {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('/messages?')) return Response.json({ messages: listed });
        const id = url.split('/messages/')[1]?.split('?')[0] ?? '';
        return Response.json({ id, internalDate: '1765500000000', payload: { headers: [{ name: 'Subject', value: id }] } });
      }),
    );
    return calls;
  }
  const items = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM inbox_items WHERE account_id = 'mx'").get() as { n: number }).n;
  const row = () => sqlite.prepare("SELECT * FROM mail_accounts WHERE id = 'mx'").get() as unknown as AccountRow;

  test('imports in resumable batches, never duplicates, and an unchanged mailbox costs one write', async () => {
    sqlite
      .prepare("INSERT INTO mail_accounts (id, user_id, provider, email, access_token, expires_at, created_at) VALUES ('mx', 's4', 'google', 's4@example.com', ?, ?, 0)")
      .run(await encrypt('tok'), Date.now() + 3_600_000);
    let calls = gmail();
    const first = await syncAccount(row(), 'https://app.example', new Budget(12));
    expect(first).toEqual({ added: 11, error: null, more: true });
    expect(calls).toHaveLength(12);
    expect(row().last_sync_at).toBeNull(); // still due, so the next call continues
    calls = gmail();
    const second = await syncAccount(row(), 'https://app.example');
    expect(second).toEqual({ added: 14, error: null, more: false });
    expect(calls).toHaveLength(15);
    expect(items()).toBe(25);
    calls = gmail();
    const before = rowsWritten();
    expect(await syncAccount(row(), 'https://app.example')).toEqual({ added: 0, error: null, more: false });
    expect(calls).toHaveLength(1); // only the list call
    expect(rowsWritten() - before).toBe(1); // last_sync_at
    expect(items()).toBe(25);
    const success = row().last_successful_sync_at;
    expect(success).toBeGreaterThan(0);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })));
    expect((await syncAccount(row(), 'https://app.example')).error).toMatch(/access expired/i);
    expect(row().last_successful_sync_at).toBe(success);
  });

  test('a budget too small to start defers the mailbox without touching it', async () => {
    const calls = gmail();
    expect(await syncAccount(row(), 'https://app.example', new Budget(2))).toEqual({ added: 0, error: null, more: true });
    expect(calls).toHaveLength(0);
  });

  test('the badge count reads only new items through the index, capped', async () => {
    const plan = sqlite.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM (SELECT 1 FROM inbox_items WHERE user_id = 's4' AND status = 'new' LIMIT 999)").all() as { detail: string }[];
    expect(plan.map((p) => p.detail).join(' ')).toContain('USING COVERING INDEX inbox_user_status');
  });
});
