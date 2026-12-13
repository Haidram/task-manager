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

/** Storage key of the signed-in user's data; null until initStore runs. */
let currentKey: string | null = null;

/**
 * Load the signed-in user's data. On first sign-in, data saved before accounts existed
 * is adopted so nothing is lost, then removed so another user on this browser can't inherit it.
 */
/** Permanently delete the account on the server, then clear this browser's copy of the user's tasks. */
export async function deleteAccount() {
  const res = await fetch('/api/me', { method: 'DELETE', credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not delete your account. Try again.');
  const key = currentKey;
  currentKey = null; // stop the persistence effect from writing it back
  try {
    if (key) localStorage.removeItem(key);
  } catch {
    /* Storage may be unavailable; the server data is already gone. */
  }
  window.location.href = '/';
}

export function initStore(user: SessionUser) {
  currentKey = stateKey(user.id);
  let raw = localStorage.getItem(currentKey);
  if (!raw) {
    raw = localStorage.getItem(LEGACY_STATE_KEY);
    if (raw) localStorage.removeItem(LEGACY_STATE_KEY);
  }
  const loaded = parseState(raw);
  if (raw && !loaded) loadError.value = 'Saved data could not be read, so sample data was loaded instead.';
  const profile = { id: SELF_ID, name: user.name || user.email, email: user.email, title: '' };
  const s = loaded ?? makeSeed(profile);
  s.profile = { ...s.profile, name: profile.name, email: profile.email };
  const me = s.members.find((m) => m.id === SELF_ID);
  if (me) {
    me.name = profile.name;
    me.email = profile.email;
  }
  // Empty the trash of anything older than 30 days.
  const cutoff = Date.now() - TRASH_DAYS * DAY;
  s.tasks = s.tasks.filter((t) => t.deletedAt == null || t.deletedAt > cutoff);
  state.value = s;
}

if (typeof window !== 'undefined') {
  effect(() => {
    const value = state.value;
    if (!currentKey) return;
    try {
      localStorage.setItem(currentKey, JSON.stringify(value));
      localStorage.setItem(THEME_KEY, value.settings.theme);
    } catch {
      toast('Changes could not be saved. Browser storage may be full.', { kind: 'error' });
    }
  });
  window.addEventListener('storage', (e) => {
    if (currentKey && e.key === currentKey) {
      const next = parseState(e.newValue);
      if (next) state.value = next;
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
