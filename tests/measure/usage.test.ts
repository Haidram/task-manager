import { env } from 'cloudflare:workers';
import { writeFileSync } from 'node:fs';
import { afterAll, expect, test } from 'vitest';
import { makeSeed } from '../../src/app/lib/seed';
import { readAnalytics } from '../../src/server/analytics';
import { createSession, getUser, upsertUser } from '../../src/server/auth';
import { db, migrate } from '../../src/server/db';
import { readHistory } from '../../src/server/history';
import { runMaintenance } from '../../src/server/maintenance';
import { readChanges, readPage, rowsToTask, saveChangesDetailed, taskToRows, validateChanges } from '../../src/server/userdata';
import { GET as inboxList } from '../../src/pages/api/inbox/index';
import { measuredD1 } from './d1';

/**
 * Measured D1 usage per operation, on a real local D1 (workerd). Run with `npm run measure`.
 * rows read / written come from D1's own meta counters; cpuMs is Node CPU for the call, including the local
 * proxy to workerd, so it overstates Worker CPU (D1 query time is not Worker CPU).
 */
const { d1, raw, measure, totals, mf } = await measuredD1();
(env as unknown as { DB: D1Database }).DB = d1;
const out: Record<string, unknown> = {};
const DAY = 86_400_000;
const NOW = Date.now();
const strip = (m: { value: unknown; read: number; written: number; queries: number; cpuMs: number }) => ({ read: m.read, written: m.written, queries: m.queries, cpuMs: m.cpuMs });

function cookieCtx() {
  const jar = new Map<string, string>();
  return { cookies: { get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => jar.set(k, v), delete: (k: string) => jar.delete(k) }, url: new URL('https://x.test') } as never;
}
function synthetic(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${String(i).padStart(5, '0')}`, seq: i + 1, title: `Task number ${i} with a typical title`, description: i % 3 ? '' : 'Some notes about this task. '.repeat(4),
    status: i % 3 === 0 ? 'done' : 'todo', priority: ['low', 'medium', 'high', 'urgent'][i % 4], type: 'one_time', categoryId: `cat-${i % 5}`,
    assigneeId: 'me', creatorId: 'me', startAt: null, dueAt: NOW + ((i % 30) - 10) * DAY, allDay: i % 2 === 0, reminderMinutes: 30, recurrence: null,
    dependsOn: i > 2 && i % 10 === 0 ? [`t${String(i - 1).padStart(5, '0')}`] : [],
    subtasks: Array.from({ length: i % 4 }, (_, j) => ({ id: `s${j}`, title: `Step ${j}`, done: j === 0, completedAt: null })),
    plannedFor: null, estimateMin: 30, position: i, createdAt: NOW - (i % 60) * DAY, updatedAt: NOW - (i % 60) * DAY,
    completedAt: i % 3 === 0 ? NOW - (i % 30) * DAY : null, deletedAt: null, completions: [], source: null,
  }));
}
async function save(userId: string, body: Record<string, unknown>) {
  const c = validateChanges(body);
  if (typeof c === 'string') throw new Error(c);
  const r = await saveChangesDetailed(userId, c);
  if (r.error) throw new Error(r.error);
  return r;
}
async function fullSync(userId: string) {
  let page = await readPage(userId, null);
  let pages = 1;
  while (page.next) {
    page = await readPage(userId, page.next);
    pages++;
  }
  return pages;
}

test('measured costs', async () => {
  out.migrations = strip(await measure(() => db().then(() => null)));
  // What every new Worker isolate pays on its first database access once everything is applied.
  out.migrationCheckWarm = strip(await measure(() => migrate(d1)));
  const su = await measure(async () => {
    const u = await upsertUser('google', 'g-0', 'a@example.com', 'A');
    const c = cookieCtx();
    await createSession(c, u.id);
    return { u, c };
  });
  out.signUp = strip(su);
  const { u, c } = su.value;
  out.sessionCheck = strip(await measure(() => getUser(c)));
  const seed = makeSeed({ id: 'me', name: 'A', email: 'a@example.com', title: '' });
  const { tasks, ...meta } = seed;
  out.firstUploadSampleWorkspace = { ...strip(await measure(() => save(u.id, { state: meta, upserts: tasks }))), tasks: tasks.length };

  for (const n of [25, 300, 2000]) {
    const v = await upsertUser('google', `g-${n}`, `u${n}@example.com`, 'U');
    const list = synthetic(n);
    const sizeBefore = (await raw.prepare('SELECT 1').all()).meta.size_after ?? 0;
    for (let i = 0; i < list.length; i += 400) await save(v.id, { ...(i === 0 ? { state: meta } : {}), upserts: list.slice(i, i + 400) });
    out[`n${n}.storageBytes`] = ((await raw.prepare('SELECT 1').all()).meta.size_after ?? 0) - sizeBefore;
    // Spread the history over the past weeks, as it would be for a real user (bulk creation lands in one instant).
    await raw.prepare('UPDATE task_events SET at = at - (abs(random()) % 60) * 86400000 - 600000 WHERE user_id = ?').bind(v.id).run();
    const head = (await readPage(v.id, null)).version;
    const k = `n${n}`;
    out[`${k}.fullSync`] = { ...strip(await measure(() => fullSync(v.id))), pages: Math.ceil(n / 250) || 1 };
    out[`${k}.pullUnchanged`] = strip(await measure(() => readChanges(v.id, head)));
    const t1 = list[1] as Record<string, unknown>;
    const done = await measure(() => save(v.id, { upserts: [{ ...t1, status: 'done', completedAt: NOW, updatedAt: NOW + 1 }], bases: { [t1.id as string]: head } }));
    out[`${k}.completeTask`] = strip(done);
    out[`${k}.pullOneChange`] = strip(await measure(() => readChanges(v.id, head)));
    out[`${k}.resaveIdentical`] = strip(await measure(() => save(v.id, { upserts: [{ ...t1, status: 'done', completedAt: NOW, updatedAt: NOW + 1 }] })));
    out[`${k}.createTask`] = strip(await measure(() => save(v.id, { upserts: [{ ...t1, id: 'new1', title: 'New', status: 'todo', completedAt: null }] })));
    out[`${k}.toggleSubtask`] = strip(await measure(() => save(v.id, { upserts: [{ ...(list[3] as Record<string, unknown>), subtasks: [{ id: 's0', title: 'Step 0', done: false, completedAt: null }, { id: 's1', title: 'Step 1', done: false, completedAt: null }, { id: 's2', title: 'Step 2', done: true, completedAt: NOW }], updatedAt: NOW + 2 }] })));
    out[`${k}.settingsChange`] = strip(await measure(() => save(v.id, { state: { ...meta, settings: { ...meta.settings, dailyCapacityMin: 300 } } })));
    const twenty = list.slice(10, 30).map((t) => ({ ...t, dueAt: NOW + 3 * DAY, updatedAt: NOW + 3 }));
    out[`${k}.bulkReschedule20`] = strip(await measure(() => save(v.id, { upserts: twenty })));
    out[`${k}.undoBulkReschedule20`] = strip(await measure(() => save(v.id, { upserts: list.slice(10, 30).map((t) => ({ ...t, updatedAt: NOW + 4 })) })));
    out[`${k}.analytics7`] = strip(await measure(() => readAnalytics(d1, v.id, { tz: 'Europe/London', days: 7, now: NOW })));
    out[`${k}.analytics30`] = strip(await measure(() => readAnalytics(d1, v.id, { tz: 'Europe/London', days: 30, now: NOW })));
    out[`${k}.history30d`] = strip(await measure(() => readHistory(d1, v.id, { since: NOW - 30 * DAY, until: NOW + DAY, limit: 1000 })));
  }

  // Worker CPU for the heaviest pure-JS step: turning a 500-task page into JSON (no D1 time included).
  const page = await readPage((await upsertUser('google', 'g-2000', 'u2000@example.com', 'U')).id, null);
  // Row → task mapping plus JSON for one full page (PAGE_SIZE tasks): the Worker-side CPU of the largest response.
  const asRows = page.tasks.map((t) => taskToRows(t));
  const t0 = process.cpuUsage();
  for (let i = 0; i < 20; i++) JSON.stringify({ ...page, tasks: asRows.map((r) => rowsToTask(r.task, r.subtasks, r.deps)) });
  const cpu = process.cpuUsage(t0);
  out.cpuBuildFullPageMs = Math.round(((cpu.user + cpu.system) / 1000 / 20) * 100) / 100;
  out.fullPageBytes = JSON.stringify(page).length;

  // Inbox, for a user with one mailbox and 100 imported messages (25 new, 75 archived/converted).
  await raw.prepare("INSERT INTO mail_accounts (id, user_id, provider, email, access_token, expires_at, created_at) VALUES ('acc1', ?1, 'google', 'm@example.com', 'x', 0, 0)").bind(u.id).run();
  await raw
    .prepare(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99)
      INSERT INTO inbox_items (id, user_id, account_id, external_id, subject, received_at, status, created_at)
      SELECT 'i' || i, ?1, 'acc1', 'e' || i, 'Subject', ?2 - i * 3600000, CASE WHEN i % 4 = 0 THEN 'new' WHEN i % 4 = 1 THEN 'archived' ELSE 'converted' END, 0 FROM n`)
    .bind(u.id, NOW)
    .run();
  const inboxCtx = c as unknown as { url: URL };
  inboxCtx.url = new URL('https://x.test/api/inbox?status=new');
  out.inboxList100Items = strip(await measure(() => (inboxList as (ctx: unknown) => Promise<Response>)(inboxCtx)));
  inboxCtx.url = new URL('https://x.test/api/inbox?counts=1');
  out.inboxBadge100Items = strip(await measure(() => (inboxList as (ctx: unknown) => Promise<Response>)(inboxCtx)));
  // Mailbox sync: which of the 25 listed ids are already imported. Before: every imported id of the account.
  out.inboxKnownIdsBefore = strip(await measure(() => d1.prepare('SELECT external_id FROM inbox_items WHERE account_id = ?').bind('acc1').all()));
  const listed = JSON.stringify(Array.from({ length: 25 }, (_, i) => `e${i * 4}`));
  out.inboxKnownIdsAfter = strip(
    await measure(() => d1.prepare('SELECT external_id FROM inbox_items WHERE account_id = ?1 AND external_id IN (SELECT value FROM json_each(?2))').bind('acc1', listed).all()),
  );

  // Cron: 50 users each with 2 tasks in the trash for over 30 days.
  for (let i = 0; i < 50; i++) {
    const w = await upsertUser('google', `g-trash-${i}`, `trash${i}@example.com`, 'T');
    await save(w.id, { state: meta, upserts: [0, 1].map((j) => ({ ...(synthetic(1)[0] as Record<string, unknown>), id: `trash${j}`, deletedAt: NOW - 40 * DAY })) });
  }
  out.cronPurging100Tasks = strip(await measure(() => runMaintenance(NOW)));
  out.cronNothingToDo = strip(await measure(() => runMaintenance(NOW)));
  out.dbBytes = totals.sizeAfter;
  expect(totals.read).toBeGreaterThan(0);
}, 300_000);

afterAll(async () => {
  writeFileSync('tests/measure/results-after.json', `${JSON.stringify(out, null, 2)}\n`);
  await mf.dispose();
});
