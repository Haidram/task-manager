import { env } from 'cloudflare:workers';
import { writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { db } from '../../src/server/db';
import { saveChangesDetailed, validateChanges } from '../../src/server/userdata';
import { createD1 } from '../unit/stubs/d1';

/**
 * Measured bytes per row, per table, including that table's indexes and B-tree page slack, from SQLite's dbstat
 * (4 KB pages, as in D1). Rows are written through the app's own save path where one exists, and history, mail and
 * sessions are inserted interleaved across users in time order, as they arrive in production, so page fill is
 * realistic rather than the near-perfect fill of a bulk load. Results: results-storage.json.
 */
const { d1, sqlite } = createD1();
(env as unknown as { DB: D1Database }).DB = d1;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 15);
const U = 40;
// mulberry32: a small seeded PRNG, so runs are repeatable.
const rnd = (() => {
  let a = 42;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();
const id16 = () => Array.from({ length: 16 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(rnd() * 36)]).join('');
const words = (n: number) => Array.from({ length: n }, () => ['review', 'send', 'budget', 'meeting', 'draft', 'call', 'plan', 'fix', 'the', 'report'][Math.floor(rnd() * 10)]).join(' ');

function workspace() {
  return Array.from({ length: 155 }, (_, i) => {
    const done = rnd() < 0.35;
    return {
      id: id16(), seq: i + 1, title: words(5), description: rnd() < 0.3 ? words(25) : '', status: done ? 'done' : 'todo', priority: 'medium', type: rnd() < 0.05 ? 'perpetual' : 'one_time',
      categoryId: `cat${i % 6}`, assigneeId: 'me', creatorId: 'me', startAt: rnd() < 0.2 ? NOW + i * 3_600_000 : null, dueAt: rnd() < 0.7 ? NOW + (i - 50) * DAY : null,
      allDay: rnd() < 0.5, reminderMinutes: rnd() < 0.3 ? 30 : null, recurrence: rnd() < 0.1 ? { freq: 'weekly', interval: 1 } : null,
      dependsOn: [], subtasks: Array.from({ length: Math.floor(rnd() * 4) }, (_, j) => ({ id: id16(), title: words(3), done: rnd() < 0.5, completedAt: null, position: j })),
      plannedFor: null, estimateMin: rnd() < 0.3 ? 30 : null, position: i, createdAt: NOW - i * DAY, updatedAt: NOW - i * DAY, completedAt: done ? NOW - (i % 30) * DAY : null,
      deletedAt: i >= 150 ? NOW - 5 * DAY : null, completions: [], source: null,
    };
  });
}
const state = () => ({
  seq: 155,
  members: [{ id: 'me', name: 'Ada Lovelace', email: 'ada@example.com' }],
  notifications: Array.from({ length: 60 }, () => ({ id: id16(), kind: 'reminder', taskId: id16(), message: `Reminder: ${words(5)}`, at: NOW, readAt: rnd() < 0.7 ? NOW : null })),
  sentReminders: Object.fromEntries(Array.from({ length: 20 }, () => [id16(), NOW])),
  profile: { title: 'Engineer' },
  settings: { theme: 'dark', weekStart: 1, defaultReminderMin: 30, dailyCapacityMin: 360 },
  categories: Array.from({ length: 6 }, (_, i) => ({ id: `cat${i}`, name: words(1), color: '#3a7' })),
});

test('bytes per row by table', async () => {
  await db();
  const users = Array.from({ length: U }, () => id16());
  for (const u of users) {
    sqlite.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)').run(u, `${u.slice(0, 8)}@example.com`, 'Ada Lovelace', NOW);
    sqlite.prepare("INSERT INTO oauth_identities VALUES ('google', ?, ?, ?)").run(String(1e20 + Math.floor(rnd() * 1e15)), u, NOW);
    const c = validateChanges({ state: state(), upserts: workspace() });
    if (typeof c === 'string') throw new Error(c);
    await saveChangesDetailed(u, c);
    sqlite.prepare("INSERT INTO mail_accounts (id, user_id, provider, email, access_token, refresh_token, expires_at, created_at) VALUES (?, ?, 'google', ?, ?, ?, ?, ?)")
      .run(id16(), u, `${u.slice(0, 8)}@gmail.com`, 'x'.repeat(16 + 290), 'x'.repeat(16 + 140), NOW, NOW);
  }
  // Clear the rows the first upload produced so the per-row figures below come only from the interleaved inserts.
  sqlite.exec('DELETE FROM task_events; DELETE FROM task_occurrences');
  const accounts = sqlite.prepare('SELECT id, user_id FROM mail_accounts').all() as { id: string; user_id: string }[];
  const ev = sqlite.prepare('INSERT OR IGNORE INTO task_events (user_id, at, task_id, type, from_value, to_value) VALUES (?, ?, ?, ?, ?, ?)');
  const oc = sqlite.prepare('INSERT OR IGNORE INTO task_occurrences VALUES (?, ?, ?, ?, ?, ?)');
  const ib = sqlite.prepare(
    "INSERT INTO inbox_items (id, user_id, account_id, external_id, from_name, from_email, subject, snippet, web_url, received_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)",
  );
  const ss = sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)');
  const tb = sqlite.prepare('INSERT INTO task_tombstones VALUES (?, ?, ?, ?)');
  const types = ['created', 'completed', 'rescheduled', 'status', 'planned', 'priority', 'trashed'];
  // 200 days of activity, interleaved across users: 10 events, 1 occurrence and 1 imported email per user per day.
  for (let day = 0; day < 200; day++) {
    for (const [k, u] of users.entries()) {
      for (let e = 0; e < 10; e++) {
        const type = types[Math.floor(rnd() * types.length)] as string;
        const at = NOW - (200 - day) * DAY + e * 600_000 + k;
        const vals = type === 'rescheduled' ? [at, at + DAY] : type === 'status' ? ['todo', 'in_progress'] : type === 'completed' || type === 'created' ? [null, null] : ['medium', 'high'];
        ev.run(u, at, id16(), type, vals[0] ?? null, vals[1] ?? null);
      }
      oc.run(u, id16(), NOW - (200 - day) * DAY, id16(), NOW - (200 - day) * DAY, NOW - (200 - day) * DAY + 1);
      const acc = accounts[k] as { id: string };
      const gmail = k % 2 === 0;
      ib.run(id16(), u, acc.id, gmail ? id16() : `AAMkAG${id16()}${id16()}${id16()}${id16()}AAA=`, 'Priya Shah', 'priya@northwind.example', words(8), words(40).slice(0, 255),
        gmail ? `https://mail.google.com/mail/?authuser=ada%40gmail.com#all/${id16()}` : `https://outlook.office365.com/owa/?ItemID=AAMkAG${id16()}${id16()}${id16()}${id16()}&exvsurl=1&viewmodel=ReadMessageItem`,
        NOW - (200 - day) * DAY, NOW);
      if (day % 15 === 0) ss.run(`${id16()}${id16()}${id16()}`.slice(0, 43), u, NOW + 30 * DAY, NOW);
      if (day % 7 === 0) tb.run(u, id16(), day, NOW);
    }
  }
  const pages = sqlite.prepare('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name').all() as { name: string; bytes: number }[];
  const owner = new Map((sqlite.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type IN ('table', 'index')").all() as { name: string; tbl_name: string }[]).map((r) => [r.name, r.tbl_name]));
  const byTable: Record<string, { bytes: number; rows: number; bytesPerRow: number; parts: Record<string, number> }> = {};
  for (const p of pages) {
    const t = owner.get(p.name) ?? (p.name.startsWith('sqlite_autoindex_') ? p.name.replace(/^sqlite_autoindex_/, '').replace(/_\d+$/, '') : p.name);
    byTable[t] ??= { bytes: 0, rows: 0, bytesPerRow: 0, parts: {} };
    byTable[t].bytes += p.bytes;
    byTable[t].parts[p.name] = p.bytes;
  }
  for (const [t, v] of Object.entries(byTable)) {
    if (t.startsWith('sqlite_')) continue;
    v.rows = Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n);
    v.bytesPerRow = v.rows ? Math.round(v.bytes / v.rows) : 0;
  }
  writeFileSync(new URL('./results-storage.json', import.meta.url), `${JSON.stringify({ users: U, pageSize: 4096, byTable }, null, 2)}\n`);
  expect(byTable.tasks?.rows).toBe(U * 155);
}, 300_000);
