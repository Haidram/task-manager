import { describe, expect, test } from 'vitest';
import { makeSeed } from '../../src/app/lib/seed';
import { buildUploads, collectChanges, mergeRemote, pruneBookkeeping, snapshot } from '../../src/app/lib/outbox';
import type { AppState, Task } from '../../src/app/lib/types';

const NOW = new Date(2026, 5, 10, 9).getTime();
const base = (): AppState => makeSeed({ id: 'me', name: 'T', email: 't@example.com', title: '' }, NOW);
const edit = (s: AppState, id: string, patch: Partial<Task>): AppState => ({ ...s, tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) });

describe('outbox', () => {
  test('collects edited, created and removed tasks, and workspace changes', () => {
    const s0 = base();
    const known = snapshot(s0);
    const pending = new Set<string>();
    const [a, b] = s0.tasks as [Task, Task];
    let s = edit(s0, a.id, { title: 'Edited' });
    s = { ...s, tasks: [...s.tasks.filter((t) => t.id !== b.id), { ...a, id: 'new-task' }] };
    expect(collectChanges(s, known, pending)).toBe(false);
    expect([...pending].sort()).toEqual([a.id, b.id, 'new-task'].sort());
    // Nothing new the second time.
    pending.clear();
    expect(collectChanges(s, known, pending)).toBe(false);
    expect(pending.size).toBe(0);
    expect(collectChanges({ ...s, settings: { ...s.settings, weekStart: 0 } }, known, pending)).toBe(true);
  });

  test('builds chunked uploads with bases only for known tasks', () => {
    const s = base();
    const ids = s.tasks.map((t) => t.id);
    const pending = new Set([...ids, 'gone']);
    const ups = buildUploads(s, pending, { [ids[0] as string]: 7 }, 10);
    expect(ups.length).toBe(Math.ceil(pending.size / 10));
    const all = ups.flatMap((u) => u.upserts.map((t) => t.id));
    expect(all.sort()).toEqual([...ids].sort());
    expect(ups.flatMap((u) => u.deletes)).toEqual(['gone']);
    expect(ups[0]?.bases).toEqual({ [ids[0] as string]: 7 });
  });
});

describe('merging server data', () => {
  test('incremental: server changes and deletions apply, but pending local edits win', () => {
    const s0 = base();
    const [a, b, c] = s0.tasks as [Task, Task, Task];
    const known = snapshot(s0);
    const pending = new Set([a.id]);
    const local = edit(s0, a.id, { title: 'Local edit' });
    const merged = mergeRemote(local, { tasks: [{ ...a, title: 'Server A' }, { ...b, title: 'Server B' }], deleted: [c.id, a.id], full: false }, pending, false, known);
    const byId = new Map(merged.tasks.map((t) => [t.id, t]));
    expect(byId.get(a.id)?.title).toBe('Local edit');
    expect(byId.get(b.id)?.title).toBe('Server B');
    expect(byId.has(c.id)).toBe(false);
    // Merged-in server data is not a local edit.
    const p = new Set<string>();
    collectChanges(merged, known, p);
    expect([...p]).toEqual([a.id]);
  });

  test('full: tasks the server no longer has disappear unless they are pending', () => {
    const s0 = base();
    const [a, b] = s0.tasks as [Task, Task];
    const known = snapshot(s0);
    const merged = mergeRemote(s0, { tasks: [a], deleted: [], full: true }, new Set([b.id]), false, known);
    expect(merged.tasks.map((t) => t.id).sort()).toEqual([a.id, b.id].sort());
    const fresh = mergeRemote(s0, { tasks: [a], deleted: [], full: true }, new Set(), false, snapshot(s0));
    expect(fresh.tasks.map((t) => t.id)).toEqual([a.id]);
  });

  test('workspace settings from the server apply unless changed locally; seq never goes back', () => {
    const s0 = base();
    const remote = { ...s0, settings: { ...s0.settings, dailyCapacityMin: 120 }, seq: 1 };
    const { tasks: _t, ...meta } = remote;
    expect(mergeRemote(s0, { state: meta, tasks: [], deleted: [], full: false }, new Set(), false, snapshot(s0)).settings.dailyCapacityMin).toBe(120);
    expect(mergeRemote(s0, { state: meta, tasks: [], deleted: [], full: false }, new Set(), false, snapshot(s0)).seq).toBe(s0.seq);
    expect(mergeRemote(s0, { state: meta, tasks: [], deleted: [], full: false }, new Set(), true, snapshot(s0)).settings.dailyCapacityMin).toBe(s0.settings.dailyCapacityMin);
  });

  test('reminder bookkeeping for missing tasks is dropped', () => {
    const s = { ...base(), sentReminders: { gone: 1 }, sentOverdue: { t11: 1 } };
    const out = pruneBookkeeping(s);
    expect(out.sentReminders).toEqual({});
    expect(Object.keys(out.sentOverdue).every((id) => s.tasks.some((t) => t.id === id))).toBe(true);
  });
});
