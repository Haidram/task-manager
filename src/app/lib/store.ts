import { computed, effect, signal } from '@preact/signals';
import { DAY } from './dates';
import { nextOccurrence } from './recurrence';
import { DEFAULT_SETTINGS, makeSeed, makeStarter, uid } from './seed';
import { blockers, isDone, live } from './tasks';
import type { AppNotification, AppState, Category, Profile, Settings, Status, Task, ThemePref } from './types';
import { SELF_ID } from './types';

import { idbDelete, idbGet, idbPut } from './idb';
import { buildUploads, collectChanges, type Known, type Meta, mergeRemote, metaOf, pruneBookkeeping, type Remote, snapshot } from './outbox';
import { signOut as baseSignOut, LAST_USER_KEY, LEGACY_STATE_KEY, type SessionUser, stateKey } from './session';
import { calendarUser, invalidateCalendar, initCalendarPrivacy, verifyCalendarUser } from './calendar-privacy';

export { fetchMe } from './session';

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

/** Profile name and email always come from the signed-in account; trash older than 30 days is hidden. */
function withAccount(s: AppState, user: SessionUser): AppState {
  const name = user.name || user.email;
  const cutoff = Date.now() - TRASH_DAYS * DAY;
  const members = s.members.map((m) => (m.id === SELF_ID ? { ...m, name, email: user.email } : m));
  return { ...s, profile: { ...s.profile, id: SELF_ID, name, email: user.email }, members, tasks: s.tasks.filter((t) => t.deletedAt == null || t.deletedAt > cutoff) };
}

export const loadError = signal<string | null>(null);
export const state = signal<AppState>(emptyState());

/* ---------------- Server sync ----------------
 * D1 is the source of truth. This browser keeps the workspace in IndexedDB, so pages open instantly and work
 * offline, and talks to the server only about differences:
 *
 * - Pull: `GET /api/data?since=<cursor>` returns nothing when no other device changed anything (one row read on the
 *   server), else only the changed tasks and deletions. The first load on a device pages through everything once.
 * - Push: local edits go into a persistent outbox (`pending` task ids + `pendingMeta`). Uploads say which server
 *   version each task copy is based on (`bases`), so the server can detect edits made elsewhere meanwhile and keep
 *   the later one. A losing edit is replaced by the server's copy and the user is told.
 * - Tabs: every tab persists to IndexedDB and announces it on a BroadcastChannel; the others adopt the record.
 *   Uploads run under a Web Lock, so two tabs never send the same changes at once.
 */

export type SyncStatus = 'saved' | 'saving' | 'offline' | 'error';
export const syncStatus = signal<SyncStatus>('saved');
/** Newest server sync version this tab has seen (from loads or saves). Insights uses it to skip refetching. */
export const latestVersion = signal(0);
/** True while this tab is fetching other devices' changes (used for subtle loading states). */
export const pullInFlight = signal(false);

const RECORD_VERSION = 2;
const journalKey = (userId: string) => `tm:journal:${userId}`;
const legacyDirtyKey = (userId: string) => `tm:dirty:v1:${userId}`;
const PULL_INTERVAL_MS = 30_000;

interface LocalRecord {
  v: typeof RECORD_VERSION;
  userId: string;
  state: AppState;
  cursor: number | null;
  bases: Record<string, number>;
  pending: string[];
  pendingMeta: boolean;
  savedAt: number;
}

interface ServerPage {
  user: SessionUser;
  exists: boolean;
  version: number;
  state?: Meta | null;
  tasks: Task[];
  versions: Record<string, number>;
  next: string | null;
}
type ServerChanges = { user: SessionUser; version: number } & (
  | { unchanged: true }
  | { reset: true }
  | { state: Meta | null; tasks: Task[]; versions: Record<string, number>; deleted: string[] }
);

let currentUser: SessionUser | null = null;
let cursor: number | null = null;
let bases: Record<string, number> = {};
const pending = new Set<string>();
let pendingMeta = false;
let known: Known = { tasks: new Map(), meta: '' };
let adopting = false;
let lastSavedAt = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let persistQueued = false;
let persisting: Promise<unknown> | null = null;
let retryMs = 0;
let lastPull = 0;
let pulling: Promise<void> | null = null;
let channel: BroadcastChannel | null = null;
const tabId = uid();

class SyncError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function toLogin() {
  invalidateCalendar();
  window.location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', ...init, headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } });
  if (res.status === 401) {
    toLogin();
    throw new SyncError('Signed out.', 401);
  }
  if (!res.ok) throw new SyncError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status}).`, res.status);
  return (await res.json()) as T;
}

function seeVersion(v: number) {
  if (v > latestVersion.value) latestVersion.value = v;
}

/* ----- Local persistence ----- */

function record(): LocalRecord | null {
  if (!currentUser) return null;
  return { v: RECORD_VERSION, userId: currentUser.id, state: state.value, cursor, bases, pending: [...pending], pendingMeta, savedAt: Date.now() };
}

/** Save the record to IndexedDB (coalesced per microtask) and tell other tabs. */
function persist() {
  if (persistQueued || !currentUser) return;
  persistQueued = true;
  queueMicrotask(() => {
    persistQueued = false;
    const r = record();
    if (!r) return;
    lastSavedAt = r.savedAt;
    persisting = idbPut(r.userId, r).then(() => {
      persisting = null;
      channel?.postMessage({ from: tabId, savedAt: r.savedAt });
    });
  });
}

function adopt(r: LocalRecord, user: SessionUser) {
  adopting = true;
  try {
    cursor = r.cursor;
    bases = r.bases ?? {};
    pending.clear();
    for (const id of r.pending ?? []) pending.add(id);
    pendingMeta = !!r.pendingMeta;
    lastSavedAt = r.savedAt;
    known = snapshot(r.state);
    state.value = withAccount(r.state, user);
    known.meta = JSON.stringify(metaOf(state.value));
    if (cursor != null) seeVersion(cursor);
  } finally {
    adopting = false;
  }
}

/** Another tab saved: take its record if it's newer than ours. */
async function adoptIfNewer() {
  if (!currentUser) return;
  const r = await idbGet<LocalRecord>(currentUser.id);
  if (r?.v === RECORD_VERSION && r.savedAt > lastSavedAt) adopt(r, currentUser);
}

/** Apply server data without marking it as local edits. */
function applyRemote(remote: Remote) {
  adopting = true;
  try {
    let next = mergeRemote(state.value, remote, pending, pendingMeta, known);
    if (remote.full) next = pruneBookkeeping(next);
    state.value = currentUser ? withAccount(next, currentUser) : next;
    if (!pendingMeta) known.meta = JSON.stringify(metaOf(state.value));
  } finally {
    adopting = false;
  }
  persist();
}

/* ----- Pull ----- */

async function fullSync(first?: ServerPage) {
  let page = first ?? (await request<ServerPage>('/api/data'));
  const head = page;
  if (head.user.id === currentUser?.id && calendarUser.peek() !== head.user.id) verifyCalendarUser(head.user.id);
  const tasks: Task[] = [...page.tasks];
  const versions = { ...page.versions };
  while (page.next) {
    page = await request<ServerPage>(`/api/data?after=${encodeURIComponent(page.next)}`);
    tasks.push(...page.tasks);
    Object.assign(versions, page.versions);
  }
  if (!head.exists) {
    // A brand-new account (or one that never synced): upload everything this browser has.
    for (const t of state.value.tasks) pending.add(t.id);
    pendingMeta = true;
    cursor = head.version;
    seeVersion(head.version);
    persist();
    return;
  }
  bases = { ...versions };
  applyRemote({ state: head.state ?? null, tasks, deleted: [], full: true });
  cursor = head.version;
  seeVersion(head.version);
  persist();
}

async function pullNow() {
  if (!currentUser) return;
  lastPull = Date.now();
  if (cursor == null) return fullSync();
  const res = await request<ServerChanges>(`/api/data?since=${cursor}`);
  if (res.user.id !== currentUser.id) {
    invalidateCalendar();
    // Signed in as someone else since this copy was saved: start over with the right account.
    writeLastUser(res.user);
    window.location.reload();
    return;
  }
  if (calendarUser.peek() !== res.user.id) verifyCalendarUser(res.user.id);
  seeVersion(res.version);
  if ('unchanged' in res) return;
  if ('reset' in res) return fullSync();
  Object.assign(bases, res.versions);
  applyRemote({ state: res.state, tasks: res.tasks, deleted: res.deleted, full: false });
  for (const id of res.deleted) if (!pending.has(id)) delete bases[id];
  cursor = res.version;
  persist();
}

/** Fetch other devices' changes (deduplicated, and at most every 30 s unless forced). */
function pull(force = false): Promise<void> {
  if (!currentUser || !navigator.onLine) return Promise.resolve();
  if (!force && Date.now() - lastPull < PULL_INTERVAL_MS) return Promise.resolve();
  if (!pulling) pullInFlight.value = true;
  pulling ??= pullNow()
    .then(() => {
      if (syncStatus.value === 'offline') syncStatus.value = pending.size || pendingMeta ? 'saving' : 'saved';
      loadError.value = null;
    })
    .catch((err: unknown) => {
      if (!(err instanceof SyncError)) syncStatus.value = 'offline';
    })
    .finally(() => {
      pulling = null;
      pullInFlight.value = false;
    });
  return pulling;
}

/* ----- Push ----- */

function scheduleFlush(delay = 800) {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => void flush(), delay);
}

function withLock(fn: () => Promise<void>): Promise<void> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks || !currentUser) return fn();
  return locks.request(`tm-upload:${currentUser.id}`, fn) as Promise<void>;
}

/** Upload the outbox. */
async function flush() {
  flushTimer = null;
  if (!currentUser || cursor == null) return;
  if (!navigator.onLine) {
    syncStatus.value = 'offline';
    return;
  }
  await withLock(async () => {
    if (persisting) await persisting;
    await adoptIfNewer();
    if (collectChanges(state.value, known, pending)) pendingMeta = true;
    if (!pending.size && !pendingMeta) {
      syncStatus.value = 'saved';
      return;
    }
    const hadError = syncStatus.value === 'error';
    syncStatus.value = 'saving';
    let conflicts = 0;
    let removed = 0;
    try {
      const uploads = buildUploads(state.value, pending, bases);
      if (!uploads.length) uploads.push({ upserts: [], deletes: [], bases: {}, sent: new Map() });
      for (const [i, up] of uploads.entries()) {
        const metaJson = known.meta;
        const withMeta = i === 0 && pendingMeta;
        const res = await request<{ version: number; bumped: boolean; conflicts: { task: Task; version: number }[]; gone?: string[] }>('/api/data', {
          method: 'POST',
          body: JSON.stringify({ upserts: up.upserts, deletes: up.deletes, bases: up.bases, ...(withMeta ? { state: metaOf(state.value) } : {}) }),
        });
        seeVersion(res.version);
        // Anything edited again while the request was in flight stays pending.
        collectChanges(state.value, known, pending);
        const lost = new Map(res.conflicts.map((c) => [c.task.id, c]));
        const gone = new Set(res.gone ?? []);
        for (const [id, json] of up.sent) {
          // A saved delete: the server copy is gone, so a re-created copy (undo) must upload without a base.
          if (json === '') delete bases[id];
          // Edited (or re-created/deleted) again while the request was in flight: still pending.
          if ((known.tasks.get(id) ?? '') !== json) continue;
          if (!lost.has(id)) pending.delete(id);
          if (json === '') delete bases[id];
          else if (!lost.has(id) && res.bumped) bases[id] = res.version;
        }
        if (gone.size) {
          // Edited here while another device permanently deleted them: the delete stands.
          removed += gone.size;
          for (const id of gone) {
            pending.delete(id);
            delete bases[id];
          }
          applyRemote({ tasks: [], deleted: [...gone], full: false });
        }
        if (lost.size) {
          conflicts += lost.size;
          for (const c of lost.values()) {
            pending.delete(c.task.id);
            bases[c.task.id] = c.version;
          }
          applyRemote({ tasks: [...lost.values()].map((c) => c.task), deleted: [], full: false });
        }
        if (withMeta && known.meta === metaJson) pendingMeta = false;
        // Nothing else was saved between our cursor and this save: our cursor can move past it.
        if (res.bumped && cursor === res.version - 1) cursor = res.version;
        persist();
      }
      retryMs = 0;
      syncStatus.value = pending.size || pendingMeta ? 'saving' : 'saved';
      if (removed) toast(`${removed === 1 ? 'A task you edited was' : `${removed} tasks you edited were`} permanently deleted on another device, so the edit wasn’t saved.`);
      if (conflicts) toast(`${conflicts === 1 ? 'A task was' : `${conflicts} tasks were`} changed on another device more recently. The newer version was kept.`);
      if (pending.size || pendingMeta) scheduleFlush(300);
    } catch (err) {
      const status = err instanceof SyncError ? err.status : 0;
      if (status === 401) return;
      if (status === 400 || status === 413) {
        // The server refused the data itself; retrying won't help until the user changes something.
        if (!hadError) toast(`Changes couldn’t be saved: ${(err as Error).message}`, { kind: 'error' });
        syncStatus.value = 'error';
        return;
      }
      syncStatus.value = status === 0 ? 'offline' : 'error';
      retryMs = Math.min(Math.max(retryMs * 2, 3000), 60_000);
      scheduleFlush(retryMs);
    }
  });
}

/** Pull, then push. */
async function syncNow(forcePull = false) {
  await pull(forcePull);
  scheduleFlush(0);
}

/* ----- Boot ----- */

function readLastUser(): SessionUser | null {
  try {
    const u = JSON.parse(localStorage.getItem(LAST_USER_KEY) ?? 'null') as SessionUser | null;
    return u && typeof u.id === 'string' ? u : null;
  } catch {
    return null;
  }
}

function writeLastUser(u: SessionUser | null) {
  try {
    if (u) localStorage.setItem(LAST_USER_KEY, JSON.stringify(u));
    else localStorage.removeItem(LAST_USER_KEY);
  } catch {
    /* ignore */
  }
}

/** The local record, preferring an emergency journal written while the page was closing, if newer. */
async function readLocal(userId: string): Promise<LocalRecord | null> {
  const r = await idbGet<LocalRecord>(userId);
  let journal: LocalRecord | null = null;
  try {
    journal = JSON.parse(localStorage.getItem(journalKey(userId)) ?? 'null') as LocalRecord | null;
    localStorage.removeItem(journalKey(userId));
  } catch {
    /* ignore */
  }
  const best = journal?.v === RECORD_VERSION && (!r || journal.savedAt > r.savedAt) ? journal : r;
  return best?.v === RECORD_VERSION ? best : null;
}

/** The pre-IndexedDB copy in localStorage, if any; removed once read. */
function takeLegacyCopy(userId: string): { local: AppState | null; dirty: boolean } {
  try {
    const raw = localStorage.getItem(stateKey(userId)) ?? localStorage.getItem(LEGACY_STATE_KEY);
    const dirty = localStorage.getItem(legacyDirtyKey(userId)) === '1';
    for (const k of [stateKey(userId), LEGACY_STATE_KEY, legacyDirtyKey(userId)]) localStorage.removeItem(k);
    return { local: parseState(raw), dirty };
  } catch {
    return { local: null, dirty: false };
  }
}

function connect(user: SessionUser) {
  currentUser = user;
  writeLastUser(user);
  if (typeof BroadcastChannel !== 'undefined') {
    channel?.close();
    channel = new BroadcastChannel(`tm:${user.id}`);
    channel.onmessage = (e: MessageEvent<{ from: string; savedAt: number }>) => {
      if (e.data.from !== tabId && e.data.savedAt > lastSavedAt) void adoptIfNewer();
    };
  }
}

/**
 * Start the app: show the local copy at once when there is one (then sync in the background), otherwise load
 * from the server. Returns false when the user isn't signed in. One request when nothing changed elsewhere.
 */
export async function startApp(): Promise<boolean> {
  initCalendarPrivacy();
  const last = readLastUser();
  if (last) {
    const r = await readLocal(last.id);
    if (r) {
      connect(last);
      adopt(r, last);
      void syncNow(true);
      return true;
    }
  }
  let first: ServerPage;
  try {
    first = await request<ServerPage>('/api/data');
  } catch (err) {
    if (err instanceof SyncError && err.status === 401) return false;
    throw err instanceof SyncError ? err : new Error('Can’t reach the server.');
  }
  const user = first.user;
  connect(user);
  if (calendarUser.peek() !== user.id) verifyCalendarUser(user.id);
  const saved = await readLocal(user.id);
  if (saved) {
    adopt(saved, user);
    void syncNow(true);
    return true;
  }
  // First time on this device (or the first run since the switch from localStorage).
  const { local, dirty } = takeLegacyCopy(user.id);
  adopting = true;
  state.value = withAccount(local ?? (first.exists ? emptyState() : makeStarter({ id: SELF_ID, name: user.name || user.email, email: user.email, title: '' })), user);
  adopting = false;
  known = snapshot(state.value);
  if (local && dirty && first.exists) {
    // Edits made offline before the upgrade: keep them and upload them.
    for (const t of local.tasks) pending.add(t.id);
    pendingMeta = true;
  }
  if (!first.exists && local === null) known = { tasks: new Map(), meta: '' };
  await fullSync(first);
  scheduleFlush(0);
  return true;
}

/** Flush what's pending, then remove this browser's copy (when everything was saved) and sign out. */
export async function signOut() {
  try {
    await Promise.race([flush(), new Promise((r) => setTimeout(r, 3000))]);
    if (currentUser && !pending.size && !pendingMeta) {
      await idbDelete(currentUser.id);
      writeLastUser(null);
    }
  } finally {
    await baseSignOut();
  }
}

/** Permanently delete the account on the server, then clear this browser's copy of the user's data. */
export async function deleteAccount() {
  const res = await fetch('/api/me', { method: 'DELETE', credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not delete your account. Try again.');
  const user = currentUser;
  // Stop saving before clearing, so nothing is written back.
  currentUser = null;
  cursor = null;
  if (flushTimer) clearTimeout(flushTimer);
  channel?.close();
  if (user) {
    await idbDelete(user.id);
    try {
      for (const k of [journalKey(user.id), stateKey(user.id), legacyDirtyKey(user.id), LAST_USER_KEY]) localStorage.removeItem(k);
    } catch {
      /* Storage may be unavailable; the server data is already gone. */
    }
  }
  window.location.href = '/';
}

if (typeof window !== 'undefined') {
  effect(() => {
    const value = state.value;
    if (!currentUser) return;
    try {
      localStorage.setItem(THEME_KEY, value.settings.theme);
    } catch {
      /* ignore */
    }
    if (adopting) return;
    if (collectChanges(value, known, pending)) pendingMeta = true;
    if (cursor != null && (pending.size || pendingMeta) && syncStatus.peek() === 'saved') syncStatus.value = 'saving';
    persist();
    if (cursor != null) scheduleFlush();
  });
  window.addEventListener('online', () => void syncNow(true));
  window.addEventListener('pagehide', () => {
    // An IndexedDB write may not finish while the page unloads; keep a synchronous copy until the next load.
    if (!currentUser || (!persistQueued && !persisting)) return;
    try {
      const r = record();
      if (r) localStorage.setItem(journalKey(r.userId), JSON.stringify(r));
    } catch {
      /* Too large for localStorage: the IndexedDB write usually completes anyway. */
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void syncNow();
      return;
    }
    // Leaving the page: send small pending changes now, in case the tab is closed. The response can't be
    // processed, so they stay pending; re-sending them later is a no-op on the server.
    if (!currentUser || cursor == null || (!pending.size && !pendingMeta)) return;
    collectChanges(state.value, known, pending);
    const [up] = buildUploads(state.value, pending, bases, 50);
    if (!up || pending.size > 50) return;
    const body = JSON.stringify({ upserts: up.upserts, deletes: up.deletes, bases: up.bases, ...(pendingMeta ? { state: metaOf(state.value) } : {}) });
    if (body.length < 60_000) void fetch('/api/data', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/json' }, body }).catch(() => {});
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

export function createTask(input: TaskInput, opts: { silent?: boolean; toastLabel?: string } = {}): Task {
  if (input.source?.startsWith('calendar:')) {
    const linked = state.value.tasks.find((t) => t.source === input.source);
    if (linked) { toast('This event already has a linked task. Check Tasks or Trash.'); return linked; }
  }
  let created: Task | null = null;
  commit(opts.silent ? null : opts.toastLabel ?? `Created “${truncate(input.title)}”`, (d) => {
    created = buildTask(d, input);
    d.tasks.push(created);
  });
  return created as unknown as Task;
}

/** Copy a task as a new open task: same details and subtasks (unchecked), with no history. */
export function duplicateTask(id: string): Task | null {
  const t = tasksById.value.get(id);
  if (!t) return null;
  const { id: _id, seq: _seq, createdAt: _c, updatedAt: _u, position: _p, completedAt: _done, deletedAt: _d, seriesId: _s, ...rest } = structuredClone(t);
  return createTask(
    {
      ...rest,
      title: `${t.title} (copy)`,
      status: t.status === 'done' ? 'todo' : t.status,
      completions: [],
      subtasks: t.subtasks.map((st) => ({ ...st, id: uid(), done: false, completedAt: null })),
    },
    { toastLabel: `Duplicated “${truncate(t.title)}”` },
  );
}

const CATEGORY_COLORS: Category['color'][] = ['blue', 'violet', 'amber', 'teal', 'pink', 'gray'];
const NAMED_COLORS: Record<string, Category['color']> = { work: 'blue', product: 'violet', personal: 'amber' };

/** Work, Product and Personal get their design colours; anything else gets the first colour not yet in use. */
export function newCategoryColor(name: string, existing: readonly Category[]): Category['color'] {
  const named = NAMED_COLORS[name.trim().toLowerCase()];
  if (named) return named;
  const used = new Set(existing.map((c) => c.color));
  return CATEGORY_COLORS.find((c) => !used.has(c)) ?? CATEGORY_COLORS[existing.length % CATEGORY_COLORS.length] ?? 'gray';
}

export function createCategory(name: string): Category {
  const existing = state.value.categories.find((c) => c.name.toLowerCase() === name.trim().toLowerCase());
  if (existing) return existing;
  const cat: Category = { id: uid(), name: name.trim(), color: newCategoryColor(name, state.value.categories) };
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
      source: t.source?.startsWith('calendar:') ? null : t.source,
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

/**
 * Give a Kanban column exactly the order of `ids`: used when a card is reordered on a sorted board,
 * so the order the person sees becomes the manual order. Only positions change.
 */
export function arrangeColumn(ids: string[], label: string) {
  if (!ids.length) return;
  commit(label, (d) => {
    const byId = new Map(d.tasks.map((t) => [t.id, t]));
    ids.forEach((id, i) => {
      const t = byId.get(id);
      if (t) t.position = (i + 1) * 1024;
    });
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

/** Mark a set of notifications (for example, one task's group) read or unread. */
export function setNotificationsRead(ids: readonly string[], read: boolean) {
  const set = new Set(ids);
  const changes = state.value.notifications.some((n) => set.has(n.id) && !!n.readAt !== read);
  if (!changes) return;
  commit(null, (d) => {
    const now = Date.now();
    for (const n of d.notifications) if (set.has(n.id)) n.readAt = read ? (n.readAt ?? now) : null;
  });
}

/**
 * Remove notifications with an Undo toast. The global undo keeps notifications as they are now (so undoing a task
 * edit never resurrects dismissed alerts), so this Undo restores the removed notifications itself.
 */
export function removeNotifications(ids: readonly string[], label: string) {
  const set = new Set(ids);
  const removed = state.value.notifications.filter((n) => set.has(n.id));
  if (!removed.length) return;
  commit(null, (d) => {
    d.notifications = d.notifications.filter((n) => !set.has(n.id));
  });
  toast(label, {
    action: {
      label: 'Undo',
      run: () =>
        commit(null, (d) => {
          const have = new Set(d.notifications.map((n) => n.id));
          const back = removed.filter((n) => !have.has(n.id));
          d.notifications = [...d.notifications, ...back].sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
        }),
    },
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
  commit('Loaded sample data', (d) => {
    Object.assign(d, next);
  });
}

/**
 * Delete this account's task history on the server (Insights' reschedules, reopens, recurring consistency and
 * streak history). Tasks are untouched. Returns how many records were removed.
 */
export async function clearHistory(): Promise<number> {
  const res = await request<{ events: number; occurrences: number; version: number }>('/api/history', { method: 'DELETE' });
  // A newer version makes Insights drop its cached figures.
  seeVersion(res.version);
  return res.events + res.occurrences;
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
