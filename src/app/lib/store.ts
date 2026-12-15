import { computed, effect, signal } from '@preact/signals';
import { DAY } from './dates';
import { nextOccurrence } from './recurrence';
import { DEFAULT_SETTINGS, makeSeed, uid } from './seed';
import { blockers, isDone, live } from './tasks';
import type { AppNotification, AppState, Category, Profile, Settings, Status, Task, ThemePref } from './types';
import { SELF_ID } from './types';

import { LEGACY_STATE_KEY, type SessionUser, stateKey } from './session';

export { fetchMe, signOut } from './session';

const THEME_KEY = 'tm:theme';
const TRASH_DAYS = 30;

/* ---------------- State ---------------- */

function parseState(raw: string | null): AppState | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as AppState & { inbox?: unknown };
    if (s?.version !== 1 || !Array.isArray(s.tasks)) return null;
    // Inbox items now come from connected mailboxes on the server.
    delete s.inbox;
    s.settings = { ...DEFAULT_SETTINGS, ...s.settings, notify: { ...DEFAULT_SETTINGS.notify, ...s.settings?.notify } };
    return s;
  } catch {
    return null;
  }
}

function emptyState(): AppState {
  return {
    version: 1,
    seq: 0,
    tasks: [],
    categories: [],
    members: [],
    notifications: [],
    settings: DEFAULT_SETTINGS,
    profile: { id: SELF_ID, name: '', email: '', title: '' },
    sentReminders: {},
    sentOverdue: {},
  };
}

export const loadError = signal<string | null>(null);
export const state = signal<AppState>(emptyState());

/** Storage key of the signed-in user's local copy; null until initStore runs. */
let currentKey: string | null = null;
let currentUser: SessionUser | null = null;

/* ---------------- Server sync ----------------
 * The server (D1) is the source of truth. The browser keeps a copy in localStorage so the
 * app opens instantly and keeps working offline. Edits are diffed against what the server
 * last confirmed and uploaded in small batches a moment after they happen.
 */

export type SyncStatus = 'saved' | 'saving' | 'offline' | 'error';
export const syncStatus = signal<SyncStatus>('saved');
/** Bumped whenever the server's copy changes (a save landed, or another device's edits were loaded). */
export const serverRevision = signal(0);

type Meta = Omit<AppState, 'tasks'>;
interface ServerData {
  exists: boolean;
  state: Meta | null;
  tasks: Task[];
}

const metaOf = (s: AppState): Meta => {
  const { tasks: _tasks, ...rest } = s;
  return rest;
};

/** What the server has, as JSON per task. null = unknown (not loaded yet). */
let synced: { tasks: Map<string, string>; meta: string } | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let inflight = false;
let retryMs = 0;
let lastRefresh = 0;
const dirtyKey = (userId: string) => `tm:dirty:v1:${userId}`;
const CHUNK = 400;

function snapshotOf(s: AppState) {
  return { tasks: new Map(s.tasks.map((t) => [t.id, JSON.stringify(t)])), meta: JSON.stringify(metaOf(s)) };
}

function diff(s: AppState) {
  if (!synced) return null;
  const upserts: Task[] = [];
  const seen = new Set<string>();
  for (const t of s.tasks) {
    seen.add(t.id);
    if (synced.tasks.get(t.id) !== JSON.stringify(t)) upserts.push(t);
  }
  const deletes = [...synced.tasks.keys()].filter((id) => !seen.has(id));
  const metaJson = JSON.stringify(metaOf(s));
  const metaChanged = metaJson !== synced.meta;
  if (!upserts.length && !deletes.length && !metaChanged) return null;
  return { upserts, deletes, metaJson, meta: metaChanged ? metaOf(s) : undefined };
}

function setDirty(dirty: boolean) {
  if (!currentUser) return;
  try {
    if (dirty) localStorage.setItem(dirtyKey(currentUser.id), '1');
    else localStorage.removeItem(dirtyKey(currentUser.id));
  } catch {
    /* ignore */
  }
}

function scheduleFlush(delay = 800) {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => void flush(), delay);
}

class SaveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function post(body: unknown, keepalive = false) {
  const res = await fetch('/api/data', {
    method: 'POST',
    credentials: 'same-origin',
    keepalive,
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 401) {
    window.location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
    throw new SaveError('Signed out.', 401);
  }
  if (!res.ok) throw new SaveError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Saving failed (${res.status}).`, res.status);
}

/** Upload everything that differs from what the server last confirmed. */
async function flush() {
  flushTimer = null;
  if (inflight || !synced) return;
  const changes = diff(state.value);
  if (!changes) {
    setDirty(false);
    syncStatus.value = 'saved';
    return;
  }
  const hadError = syncStatus.value === 'error';
  inflight = true;
  syncStatus.value = 'saving';
  let failed: Error | null = null;
  try {
    const ops: ({ kind: 'up'; task: Task } | { kind: 'del'; id: string })[] = [
      ...changes.upserts.map((task) => ({ kind: 'up' as const, task })),
      ...changes.deletes.map((id) => ({ kind: 'del' as const, id })),
    ];
    for (let i = 0; i < Math.max(ops.length, 1); i += CHUNK) {
      const chunk = ops.slice(i, i + CHUNK);
      const upserts = chunk.flatMap((o) => (o.kind === 'up' ? [o.task] : []));
      const deletes = chunk.flatMap((o) => (o.kind === 'del' ? [o.id] : []));
      const withMeta = i === 0 && changes.meta !== undefined;
      await post({ upserts, deletes, ...(withMeta ? { state: changes.meta } : {}) });
      for (const t of upserts) synced?.tasks.set(t.id, JSON.stringify(t));
      for (const id of deletes) synced?.tasks.delete(id);
      if (withMeta && synced) synced.meta = changes.metaJson;
    }
    retryMs = 0;
  } catch (err) {
    failed = err instanceof Error ? err : new Error('Saving failed.');
  } finally {
    inflight = false;
  }
  if (failed) {
    const status = failed instanceof SaveError ? failed.status : 0;
    if (status === 401) return;
    if (status === 400 || status === 413) {
      // The server refused the data itself; retrying won't help until the user changes something.
      if (!hadError) toast(`Changes couldn’t be saved: ${failed.message}`, { kind: 'error' });
      syncStatus.value = 'error';
      return;
    }
    syncStatus.value = status === 0 ? 'offline' : 'error';
    retryMs = Math.min(Math.max(retryMs * 2, 3000), 60_000);
    scheduleFlush(retryMs);
    return;
  }
  serverRevision.value++;
  if (diff(state.value)) scheduleFlush(300);
  else {
    setDirty(false);
    syncStatus.value = 'saved';
  }
}

async function fetchServerData(): Promise<ServerData> {
  const res = await fetch('/api/data', { credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (res.status === 401) {
    window.location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
    throw new Error('Signed out.');
  }
  if (!res.ok) throw new Error(`Could not load your tasks (${res.status}).`);
  return (await res.json()) as ServerData;
}

function fromServer(data: ServerData): AppState | null {
  if (!data.state) return null;
  return parseState(JSON.stringify({ ...data.state, tasks: data.tasks }));
}

/** Keep local edits that never reached the server, on top of the server's copy. */
function mergeLocal(remote: AppState, local: AppState): AppState {
  const byId = new Map(remote.tasks.map((t) => [t.id, t]));
  for (const t of local.tasks) byId.set(t.id, t);
  return { ...local, seq: Math.max(local.seq, remote.seq), tasks: [...byId.values()] };
}

function withAccount(s: AppState, user: SessionUser): AppState {
  const name = user.name || user.email;
  s.profile = { ...s.profile, id: SELF_ID, name, email: user.email };
  const me = s.members.find((m) => m.id === SELF_ID);
  if (me) {
    me.name = name;
    me.email = user.email;
  }
  // Empty the trash of anything older than 30 days.
  const cutoff = Date.now() - TRASH_DAYS * DAY;
  s.tasks = s.tasks.filter((t) => t.deletedAt == null || t.deletedAt > cutoff);
  return s;
}

/** Connect to the server after starting offline, merging anything edited meanwhile. */
async function reconnect() {
  if (synced || !currentUser) return;
  try {
    const data = await fetchServerData();
    const remote = data.exists ? fromServer(data) : null;
    synced = remote ? snapshotOf(remote) : { tasks: new Map(), meta: '' };
    if (remote) state.value = withAccount(mergeLocal(remote, state.value), currentUser);
    loadError.value = null;
    scheduleFlush(0);
  } catch {
    syncStatus.value = 'offline';
  }
}

/** Pick up changes made on another device when the user comes back to this tab. */
async function refreshFromServer() {
  if (!synced || !currentUser || inflight || flushTimer || Date.now() - lastRefresh < 15_000) return;
  if (diff(state.value)) return;
  lastRefresh = Date.now();
  const before = state.value;
  try {
    const data = await fetchServerData();
    const remote = data.exists ? fromServer(data) : null;
    // Skip if the user edited something while we were fetching.
    if (!remote || state.value !== before || !currentUser) return;
    const snap = snapshotOf(remote);
    const next = withAccount(remote, currentUser);
    const same = JSON.stringify(metaOf(next)) === JSON.stringify(metaOf(before)) && next.tasks.length === before.tasks.length && before.tasks.every((t) => snap.tasks.get(t.id) === JSON.stringify(t));
    if (same) return;
    synced = snap;
    state.value = next;
    serverRevision.value++;
  } catch {
    /* Stay on the local copy; the next save or focus will try again. */
  }
}

/** Permanently delete the account on the server, then clear this browser's copy of the user's data. */
export async function deleteAccount() {
  const res = await fetch('/api/me', { method: 'DELETE', credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not delete your account. Try again.');
  const key = currentKey;
  const user = currentUser;
  // Stop saving before clearing, so nothing is written back.
  currentKey = null;
  currentUser = null;
  synced = null;
  if (flushTimer) clearTimeout(flushTimer);
  try {
    if (key) localStorage.removeItem(key);
    if (user) localStorage.removeItem(dirtyKey(user.id));
  } catch {
    /* Storage may be unavailable; the server data is already gone. */
  }
  window.location.href = '/';
}

/**
 * Load the signed-in user's data from the server. The first time an account is used, tasks
 * already saved in this browser (or sample data for a brand-new user) are uploaded.
 * Throws when the server can't be reached and there's no local copy to work from.
 */
export async function initStore(user: SessionUser) {
  const key = stateKey(user.id);
  let raw = localStorage.getItem(key);
  if (!raw) {
    raw = localStorage.getItem(LEGACY_STATE_KEY);
    if (raw) localStorage.removeItem(LEGACY_STATE_KEY);
  }
  const local = parseState(raw);
  const dirty = localStorage.getItem(dirtyKey(user.id)) === '1';
  const seed = () => makeSeed({ id: SELF_ID, name: user.name || user.email, email: user.email, title: '' });

  let data: ServerData | null = null;
  try {
    data = await fetchServerData();
  } catch (err) {
    if (!local) throw err;
  }

  let s: AppState;
  const remote = data?.exists ? fromServer(data) : null;
  if (remote) {
    synced = snapshotOf(remote);
    s = dirty && local ? mergeLocal(remote, local) : remote;
  } else if (data) {
    // First sign-in with server storage (or an unreadable server copy): upload what this browser has.
    synced = { tasks: new Map(), meta: '' };
    if (raw && !local) loadError.value = 'Saved data could not be read, so sample data was loaded instead.';
    s = local ?? seed();
  } else {
    synced = null;
    s = local as AppState;
    syncStatus.value = 'offline';
    loadError.value = 'Can’t reach the server, so you’re working offline. Changes will sync when you reconnect.';
  }

  currentUser = user;
  currentKey = key;
  state.value = withAccount(s, user);
  scheduleFlush(0);
}

if (typeof window !== 'undefined') {
  effect(() => {
    const value = state.value;
    if (!currentKey) return;
    try {
      localStorage.setItem(currentKey, JSON.stringify(value));
      localStorage.setItem(THEME_KEY, value.settings.theme);
    } catch {
      toast('Changes could not be saved on this device. Browser storage may be full.', { kind: 'error' });
    }
    setDirty(true);
    if (synced) scheduleFlush();
  });
  window.addEventListener('storage', (e) => {
    if (currentKey && e.key === currentKey) {
      const next = parseState(e.newValue);
      if (next) state.value = next;
    }
  });
  window.addEventListener('online', () => {
    if (!synced) void reconnect();
    else scheduleFlush(0);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (!synced) void reconnect();
      else void refreshFromServer();
    } else if (synced && !inflight) {
      // Leaving the page: send small pending changes now, in case the tab is closed.
      const changes = diff(state.value);
      if (!changes || changes.upserts.length + changes.deletes.length > 50) return;
      const body = { upserts: changes.upserts, deletes: changes.deletes, ...(changes.meta !== undefined ? { state: changes.meta } : {}) };
      if (JSON.stringify(body).length < 60_000) void post(body, true).catch(() => {});
    }
  });
}

export const tasksById = computed(() => new Map(state.value.tasks.map((t) => [t.id, t])));
export const liveTasks = computed(() => state.value.tasks.filter(live));
export const categoriesById = computed(() => new Map(state.value.categories.map((c) => [c.id, c])));
export const membersById = computed(() => new Map(state.value.members.map((m) => [m.id, m])));
export const unreadCount = computed(() => state.value.notifications.filter((n) => !n.readAt).length);

/* ---------------- Toasts ---------------- */

export interface Toast {
  id: string;
  message: string;
  kind: 'info' | 'error';
  undo?: boolean;
  action?: { label: string; run: () => void };
}

export const toasts = signal<Toast[]>([]);

export function toast(message: string, opts: { kind?: Toast['kind']; undo?: boolean; action?: Toast['action'] } = {}) {
  const t: Toast = { id: uid(), message, kind: opts.kind ?? 'info', undo: opts.undo, action: opts.action };
  toasts.value = [...toasts.value.slice(-3), t];
  // Errors stay until dismissed.
  if (t.kind !== 'error') setTimeout(() => dismissToast(t.id), opts.undo ? 7000 : 4000);
}

export function dismissToast(id: string) {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

/* ---------------- Undo ---------------- */

const undoStack: { label: string; snapshot: AppState }[] = [];

/** Apply a change to a copy of the state. Undoable changes show an Undo toast. */
export function commit(label: string | null, fn: (draft: AppState) => void, opts: { undoable?: boolean } = {}) {
  const prev = state.value;
  const next = structuredClone(prev);
  fn(next);
  state.value = next;
  if (opts.undoable !== false && label) {
    undoStack.push({ label, snapshot: prev });
    if (undoStack.length > 50) undoStack.shift();
    toast(label, { undo: true });
  }
}

export function undo() {
  const last = undoStack.pop();
  if (!last) {
    toast('Nothing to undo');
    return;
  }
  // Keep notifications and settings changes that happened since.
  const current = state.value;
  state.value = { ...last.snapshot, notifications: current.notifications, settings: current.settings };
  toasts.value = toasts.value.filter((t) => !t.undo);
  toast(`Undone: ${last.label}`);
}

/* ---------------- Tasks ---------------- */

export type TaskInput = Partial<Omit<Task, 'id' | 'seq' | 'createdAt' | 'updatedAt'>> & { title: string };

export function newTaskDefaults(): Omit<Task, 'id' | 'seq' | 'title' | 'createdAt' | 'updatedAt' | 'position'> {
  return {
    description: '',
    status: 'todo',
    priority: 'medium',
    type: 'one_time',
    categoryId: null,
    assigneeId: SELF_ID,
    creatorId: SELF_ID,
    startAt: null,
    dueAt: null,
    allDay: false,
    reminderMinutes: null,
    recurrence: null,
    dependsOn: [],
    subtasks: [],
    plannedFor: null,
    estimateMin: null,
    completedAt: null,
    deletedAt: null,
    completions: [],
    source: null,
  };
}

function buildTask(draft: AppState, input: TaskInput): Task {
  const now = Date.now();
  draft.seq += 1;
  const minPos = draft.tasks.reduce((m, t) => Math.min(m, t.position), 0);
  const base = { ...newTaskDefaults(), ...input };
  if (input.reminderMinutes === undefined && base.startAt != null) base.reminderMinutes = draft.settings.defaultReminder;
  return {
    ...base,
    title: input.title.trim(),
    id: uid(),
    seq: draft.seq,
    position: minPos - 1024,
    createdAt: now,
    updatedAt: now,
    completedAt: base.status === 'done' ? now : null,
  };
}

export function createTask(input: TaskInput, opts: { silent?: boolean } = {}): Task {
  let created: Task | null = null;
  commit(opts.silent ? null : `Created “${truncate(input.title)}”`, (d) => {
    created = buildTask(d, input);
    d.tasks.push(created);
  });
  return created as unknown as Task;
}

export function createCategory(name: string): Category {
  const colors: Category['color'][] = ['blue', 'violet', 'teal', 'pink', 'amber', 'gray'];
  const existing = state.value.categories.find((c) => c.name.toLowerCase() === name.trim().toLowerCase());
  if (existing) return existing;
  const cat: Category = { id: uid(), name: name.trim(), color: colors[state.value.categories.length % colors.length] ?? 'gray' };
  commit(null, (d) => {
    d.categories.push(cat);
  });
  return cat;
}

export function updateTask(id: string, patch: Partial<Task>, label?: string) {
  commit(label ?? null, (d) => {
    const t = d.tasks.find((x) => x.id === id);
    if (!t) return;
    applyPatch(d, t, patch);
  });
}

function applyPatch(d: AppState, t: Task, patch: Partial<Task>) {
  const wasDone = isDone(t);
  Object.assign(t, patch, { updatedAt: Date.now() });
  if (patch.status && patch.status !== 'done' && wasDone) t.completedAt = null;
  if (patch.status === 'done' && !wasDone) finishTask(d, t);
}

/** Mark done, spawn the next occurrence and notify unblocked dependents. */
function finishTask(d: AppState, t: Task) {
  const now = Date.now();
  t.completedAt = now;
  t.status = 'done';
  if (t.recurrence && t.dueAt != null) {
    const nextDue = nextOccurrence(Math.max(t.dueAt, now - DAY), t.recurrence);
    const shift = nextDue - t.dueAt;
    d.seq += 1;
    d.tasks.push({
      ...structuredClone(t),
      id: uid(),
      // Links every instance of a recurring task, for occurrence history.
      seriesId: t.seriesId ?? t.id,
      seq: d.seq,
      status: 'todo',
      dueAt: nextDue,
      startAt: t.startAt != null ? t.startAt + shift : null,
      subtasks: t.subtasks.map((s) => ({ ...s, id: uid(), done: false, completedAt: null })),
      completedAt: null,
      createdAt: now,
      updatedAt: now,
      plannedFor: null,
      dependsOn: [],
    });
  }
  notifyUnblocked(d, t.id);
}

function notifyUnblocked(d: AppState, doneId: string) {
  if (!d.settings.notify.unblocked) return;
  const byId = new Map(d.tasks.map((x) => [x.id, x]));
  for (const other of d.tasks) {
    if (!live(other) || isDone(other) || !other.dependsOn.includes(doneId)) continue;
    if (blockers(other, byId).length === 0) {
      pushNotification(d, {
        kind: 'unblocked',
        taskId: other.id,
        title: `“${truncate(other.title)}” is ready to start`,
        body: 'All of its dependencies are complete.',
      });
    }
  }
}

export function completeTask(id: string): boolean {
  const t = tasksById.value.get(id);
  if (!t) return false;
  const blocking = blockers(t, tasksById.value);
  if (blocking.length && !isDone(t)) {
    toast(`Blocked by “${truncate(blocking[0]?.title ?? '')}”. Complete it first or remove the dependency.`, { kind: 'error' });
    return false;
  }
  if (t.type === 'perpetual') {
    commit(`Logged “${truncate(t.title)}”`, (d) => {
      const x = d.tasks.find((y) => y.id === id);
      if (!x) return;
      const now = Date.now();
      x.completions = [now, ...x.completions].slice(0, 365);
      x.updatedAt = now;
      if (x.recurrence && x.dueAt != null) {
        let next = x.dueAt;
        while (next <= now) next = nextOccurrence(next, x.recurrence);
        const shift = next - x.dueAt;
        x.dueAt = next;
        if (x.startAt != null) x.startAt += shift;
      }
    });
    return true;
  }
  if (isDone(t)) {
    updateTask(id, { status: 'todo' }, `Reopened “${truncate(t.title)}”`);
    return true;
  }
  updateTask(id, { status: 'done' }, `Completed “${truncate(t.title)}”`);
  return true;
}

export function setStatus(id: string, status: Status) {
  const t = tasksById.value.get(id);
  if (!t || t.status === status) return;
  if (status === 'done') {
    if (t.type === 'perpetual') {
      toast('Perpetual tasks stay open. Use “Log Completion” instead.', { kind: 'error' });
      return;
    }
    completeTask(id);
    return;
  }
  updateTask(id, { status }, `Moved “${truncate(t.title)}” to ${status === 'todo' ? 'To Do' : 'In Progress'}`);
}

/** Reorder within a Kanban column: place `id` before `beforeId` (or at end). */
export function moveTask(id: string, status: Status, beforeId: string | null) {
  const t = tasksById.value.get(id);
  if (!t) return;
  if (status === 'done' && t.status !== 'done') {
    if (blockers(t, tasksById.value).length || t.type === 'perpetual') {
      setStatus(id, status);
      return;
    }
  }
  commit(`Moved “${truncate(t.title)}”`, (d) => {
    const x = d.tasks.find((y) => y.id === id);
    if (!x) return;
    const column = d.tasks.filter((y) => live(y) && y.status === status && y.id !== id).sort((a, b) => a.position - b.position);
    const idx = beforeId ? column.findIndex((y) => y.id === beforeId) : -1;
    let pos: number;
    if (idx === -1) pos = (column.at(-1)?.position ?? 0) + 1024;
    else {
      const before = column[idx - 1]?.position ?? (column[idx]?.position ?? 0) - 2048;
      pos = (before + (column[idx]?.position ?? 0)) / 2;
    }
    x.position = pos;
    if (x.status !== status) applyPatch(d, x, { status });
  });
}

export function deleteTasks(ids: string[]) {
  if (!ids.length) return;
  const label = ids.length === 1 ? `Moved “${truncate(tasksById.value.get(ids[0] ?? '')?.title ?? 'task')}” to Trash` : `Moved ${ids.length} tasks to Trash`;
  commit(label, (d) => {
    const now = Date.now();
    for (const t of d.tasks) if (ids.includes(t.id)) t.deletedAt = now;
  });
}

export function restoreTasks(ids: string[]) {
  commit(ids.length === 1 ? 'Restored task' : `Restored ${ids.length} tasks`, (d) => {
    for (const t of d.tasks) if (ids.includes(t.id)) t.deletedAt = null;
  });
}

export function purgeTasks(ids: string[]) {
  commit(ids.length === 1 ? 'Deleted task permanently' : `Deleted ${ids.length} tasks permanently`, (d) => {
    d.tasks = d.tasks.filter((t) => !ids.includes(t.id));
    for (const t of d.tasks) t.dependsOn = t.dependsOn.filter((x) => !ids.includes(x));
  });
}

export function bulkUpdate(ids: string[], patch: Partial<Task>, label: string) {
  if (patch.status === 'done') {
    const byId = tasksById.value;
    const blocked = ids.filter((id) => {
      const t = byId.get(id);
      return t && (blockers(t, byId).some((b) => !ids.includes(b.id)) || t.type === 'perpetual');
    });
    if (blocked.length) {
      toast(`${blocked.length} selected task${blocked.length === 1 ? ' is' : 's are'} blocked or perpetual and stayed open.`, { kind: 'error' });
    }
    ids = ids.filter((id) => !blocked.includes(id));
  }
  if (!ids.length) return;
  commit(label, (d) => {
    for (const t of d.tasks) if (ids.includes(t.id)) applyPatch(d, t, { ...patch });
  });
}

/** Move dates by whole days, keeping time of day. */
export function rescheduleTo(ids: string[], dayStart: number, label: string) {
  commit(label, (d) => {
    for (const t of d.tasks) {
      if (!ids.includes(t.id)) continue;
      const target = new Date(dayStart);
      if (t.dueAt != null) {
        const due = new Date(t.dueAt);
        target.setHours(due.getHours(), due.getMinutes(), 0, 0);
        const shift = target.getTime() - t.dueAt;
        t.dueAt = target.getTime();
        if (t.startAt != null) t.startAt += shift;
      } else {
        t.dueAt = target.getTime();
        t.allDay = true;
      }
      t.updatedAt = Date.now();
    }
  });
}

/* ---------------- Notifications & reminders ---------------- */

function pushNotification(d: AppState, n: Omit<AppNotification, 'id' | 'createdAt' | 'readAt'>) {
  const note: AppNotification = { ...n, id: uid(), createdAt: Date.now(), readAt: null };
  d.notifications = [note, ...d.notifications].slice(0, 100);
  if (d.settings.notify.browser && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      new Notification(note.title, { body: note.body, tag: note.id });
    } catch {
      /* Some browsers only allow notifications from a service worker. */
    }
  }
}

export function markNotificationRead(id: string) {
  commit(null, (d) => {
    const n = d.notifications.find((x) => x.id === id);
    if (n && !n.readAt) n.readAt = Date.now();
  });
}

export function markAllRead() {
  commit(null, (d) => {
    const now = Date.now();
    for (const n of d.notifications) n.readAt ??= now;
  });
}

export function clearNotifications() {
  commit('Cleared notifications', (d) => {
    d.notifications = [];
  });
}

/** Called every 30 seconds: fire due reminders and overdue alerts once each. */
export function checkReminders(now = Date.now()) {
  const s = state.value;
  const pending: { task: Task; kind: 'reminder' | 'overdue'; anchor: number }[] = [];
  for (const t of s.tasks) {
    if (!live(t) || isDone(t)) continue;
    const anchor = t.startAt ?? t.dueAt;
    if (s.settings.notify.reminders && t.reminderMinutes != null && anchor != null) {
      const at = anchor - t.reminderMinutes * 60_000;
      if (at <= now && anchor > now - DAY && s.sentReminders[t.id] !== anchor) pending.push({ task: t, kind: 'reminder', anchor });
    }
    if (s.settings.notify.overdue && t.type !== 'perpetual' && t.dueAt != null) {
      const deadline = t.allDay ? new Date(t.dueAt).setHours(23, 59, 59, 999) : t.dueAt;
      if (deadline < now && s.sentOverdue[t.id] == null) pending.push({ task: t, kind: 'overdue', anchor: deadline });
    }
  }
  if (!pending.length) return;
  commit(null, (d) => {
    for (const p of pending) {
      if (p.kind === 'reminder') {
        d.sentReminders[p.task.id] = p.anchor;
        const mins = Math.round((p.anchor - now) / 60_000);
        pushNotification(d, {
          kind: 'reminder',
          taskId: p.task.id,
          title: truncate(p.task.title, 60),
          body: mins > 0 ? `Starts in ${mins} minute${mins === 1 ? '' : 's'}.` : 'Starting now.',
        });
      } else {
        d.sentOverdue[p.task.id] = now;
        pushNotification(d, { kind: 'overdue', taskId: p.task.id, title: `${truncate(p.task.title, 50)} is overdue`, body: 'Reschedule it or mark it done.' });
      }
    }
  });
}

/* ---------------- Settings, profile, data ---------------- */

export function updateSettings(patch: Partial<Settings>) {
  commit(null, (d) => {
    d.settings = { ...d.settings, ...patch, notify: { ...d.settings.notify, ...(patch.notify ?? {}) } };
  });
  if (patch.theme) applyTheme(patch.theme);
}

export function applyTheme(theme: ThemePref) {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* ignore */
  }
}

export function updateProfile(patch: Partial<Profile>) {
  commit(null, (d) => {
    d.profile = { ...d.profile, ...patch };
    const me = d.members.find((m) => m.id === SELF_ID);
    if (me) {
      if (patch.name) me.name = patch.name;
      if (patch.email) me.email = patch.email;
    }
  });
}

export function resetDemoData() {
  const next = makeSeed(state.value.profile);
  next.settings = state.value.settings;
  commit('Reset sample data', (d) => {
    Object.assign(d, next);
  });
}

export function clearAllTasks() {
  commit('Removed all tasks', (d) => {
    d.tasks = [];
    d.notifications = [];
  });
}

export function truncate(s: string, n = 40): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
