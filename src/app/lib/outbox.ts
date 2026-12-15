import type { AppState, Task } from './types';

/**
 * Pure helpers for the offline change queue (outbox) and for merging server data into local state.
 * Kept free of browser APIs so they can be unit tested.
 */

export type Meta = Omit<AppState, 'tasks'>;

export const metaOf = (s: AppState): Meta => {
  const { tasks: _tasks, ...rest } = s;
  return rest;
};

/** What the app last knew each task (and the rest of the workspace) to be, to spot local edits. */
export interface Known {
  tasks: Map<string, string>;
  meta: string;
}

export function snapshot(s: AppState): Known {
  return { tasks: new Map(s.tasks.map((t) => [t.id, JSON.stringify(t)])), meta: JSON.stringify(metaOf(s)) };
}

/**
 * Add every task that differs from `known` (edited, created or removed locally) to `pending`, and update `known`.
 * Returns whether the rest of the workspace changed.
 */
export function collectChanges(s: AppState, known: Known, pending: Set<string>): boolean {
  const seen = new Set<string>();
  for (const t of s.tasks) {
    seen.add(t.id);
    const json = JSON.stringify(t);
    if (known.tasks.get(t.id) !== json) {
      known.tasks.set(t.id, json);
      pending.add(t.id);
    }
  }
  for (const id of [...known.tasks.keys()]) {
    if (seen.has(id)) continue;
    known.tasks.delete(id);
    pending.add(id);
  }
  const meta = JSON.stringify(metaOf(s));
  if (meta === known.meta) return false;
  known.meta = meta;
  return true;
}

export interface Remote {
  /** Workspace settings, categories, notifications… null/undefined when not sent. */
  state?: Meta | null;
  tasks: Task[];
  deleted: string[];
  /** A full sync: local tasks the server doesn't have (and that aren't pending) are removed. */
  full: boolean;
}

/**
 * Merge server data into local state. Local edits that haven't been saved yet (`pending`, `pendingMeta`) win:
 * they'll be uploaded next, and the server resolves any conflict. Updates `known` so merged-in server data isn't
 * mistaken for local edits.
 */
export function mergeRemote(local: AppState, remote: Remote, pending: Set<string>, pendingMeta: boolean, known: Known): AppState {
  const byId = new Map(remote.full ? [] : local.tasks.map((t) => [t.id, t]));
  if (remote.full) for (const t of local.tasks) if (pending.has(t.id)) byId.set(t.id, t);
  for (const t of remote.tasks) {
    if (pending.has(t.id)) continue;
    byId.set(t.id, t);
    known.tasks.set(t.id, JSON.stringify(t));
  }
  for (const id of remote.deleted) {
    if (pending.has(id)) continue;
    byId.delete(id);
    known.tasks.delete(id);
  }
  if (remote.full) for (const id of [...known.tasks.keys()]) if (!byId.has(id)) known.tasks.delete(id);
  let next: AppState = { ...local, tasks: [...byId.values()] };
  if (remote.state && !pendingMeta) {
    next = { ...local, ...remote.state, seq: Math.max(local.seq, remote.state.seq ?? 0), tasks: next.tasks } as AppState;
    known.meta = JSON.stringify(metaOf(next));
  }
  return next;
}

/** Reminder bookkeeping is keyed by task id; drop entries for tasks that no longer exist. */
export function pruneBookkeeping(s: AppState): AppState {
  const ids = new Set(s.tasks.map((t) => t.id));
  const keep = (m: Record<string, number> | undefined) => Object.fromEntries(Object.entries(m ?? {}).filter(([id]) => ids.has(id)));
  return { ...s, sentReminders: keep(s.sentReminders), sentOverdue: keep(s.sentOverdue) };
}

export interface Upload {
  upserts: Task[];
  deletes: string[];
  bases: Record<string, number>;
  /** JSON of each task as sent, to tell afterwards whether it changed again meanwhile. */
  sent: Map<string, string>;
}

/** Build upload chunks for the pending ids (at most `size` changes each). */
export function buildUploads(s: AppState, pending: Set<string>, bases: Record<string, number>, size = 400): Upload[] {
  const byId = new Map(s.tasks.map((t) => [t.id, t]));
  const out: Upload[] = [];
  let cur: Upload | null = null;
  for (const id of pending) {
    if (!cur || cur.upserts.length + cur.deletes.length >= size) {
      cur = { upserts: [], deletes: [], bases: {}, sent: new Map() };
      out.push(cur);
    }
    const t = byId.get(id);
    if (t) {
      cur.upserts.push(t);
      cur.sent.set(id, JSON.stringify(t));
      if (bases[id] !== undefined) cur.bases[id] = bases[id] as number;
    } else {
      cur.deletes.push(id);
      cur.sent.set(id, '');
    }
  }
  return out;
}
