import { db, now } from './db';
import { type Diff, diffTask, emptyDiff, historyStatements, PREV_COLUMNS, type PrevTask, purgedEvent } from './history';

/**
 * Workspace storage in D1.
 *
 * The client still exchanges whole tasks and a workspace "state" object with /api/data; this module maps
 * them onto normalised tables (tasks, subtasks, task_dependencies, categories, user_preferences) and keeps
 * the rest of the workspace (members, notifications, profile title, counters) as JSON in user_state.
 *
 * Free-tier notes: writes use json_each() so a request costs a fixed handful of statements in one batch
 * (one query against the per-invocation limit) however many rows change, and upserts skip rows whose
 * values are unchanged, so untouched subtasks/categories cost no row writes.
 */

/** Limits that keep one account from filling the database. */
export const DATA_LIMITS = {
  maxTasks: 10_000,
  maxTaskBytes: 64 * 1024,
  maxStateBytes: 512 * 1024,
  maxChangesPerRequest: 500,
} as const;

/** Keep each bound JSON parameter well under D1's 2 MB value limit. */
const PARAM_BYTES = 900_000;

type Json = Record<string, unknown>;

export interface StoredData {
  /** False until the user's workspace has been saved for the first time. */
  exists: boolean;
  state: Json | null;
  tasks: Json[];
}

/* ---------------- Mapping between client objects and rows ---------------- */

const STATUSES = ['todo', 'in_progress', 'done'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const TYPES = ['one_time', 'perpetual'];
const FREQS = ['daily', 'weekly', 'monthly', 'yearly'];
const THEMES = ['system', 'light', 'dark'];
const COLORS = ['blue', 'violet', 'teal', 'pink', 'amber', 'gray'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const oneOf = (v: unknown, list: string[], fallback: string): string => (typeof v === 'string' && list.includes(v) ? v : fallback);
const bit = (v: unknown): 0 | 1 => (v ? 1 : 0);
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

const TASK_KEYS = new Set([
  'id', 'seq', 'title', 'description', 'status', 'priority', 'type', 'categoryId', 'assigneeId', 'creatorId', 'startAt', 'dueAt', 'allDay',
  'reminderMinutes', 'recurrence', 'dependsOn', 'subtasks', 'plannedFor', 'estimateMin', 'position', 'createdAt', 'updatedAt',
  'completedAt', 'deletedAt', 'completions', 'source',
]);

/** Columns written from a task, in table order. Everything except synced_at is compared to skip no-op updates. */
const TASK_COLUMNS = [
  'id', 'seq', 'title', 'description', 'status', 'priority', 'type', 'category_id', 'assignee_id', 'creator_id', 'start_at', 'due_at',
  'all_day', 'reminder_minutes', 'recurrence_freq', 'recurrence_interval', 'recurrence_weekdays', 'planned_for', 'estimate_min',
  'position', 'completions', 'source', 'extra', 'created_at', 'updated_at', 'completed_at', 'deleted_at',
] as const;

export type TaskRow = Record<(typeof TASK_COLUMNS)[number], string | number | null>;
export interface SubtaskRow {
  task_id: string;
  id: string;
  title: string;
  done: 0 | 1;
  completed_at: number | null;
  position: number;
}
export interface DependencyRow {
  task_id: string;
  depends_on_id: string;
  position: number;
}

/** Turn a client task into rows. Lenient: unknown or malformed values fall back to defaults. */
export function taskToRows(t: Json, t0 = now()) {
  const id = t.id as string;
  const rec = isObj(t.recurrence) && FREQS.includes(t.recurrence.freq as string) ? t.recurrence : null;
  const interval = num(rec?.interval);
  const extra: Json = {};
  for (const [k, v] of Object.entries(t)) if (!TASK_KEYS.has(k)) extra[k] = v;
  const created = num(t.createdAt) ?? t0;
  const task: TaskRow = {
    id,
    seq: num(t.seq) ?? 0,
    title: str(t.title),
    description: str(t.description),
    status: oneOf(t.status, STATUSES, 'todo'),
    priority: oneOf(t.priority, PRIORITIES, 'medium'),
    type: oneOf(t.type, TYPES, 'one_time'),
    category_id: strOrNull(t.categoryId),
    assignee_id: str(t.assigneeId, 'me'),
    creator_id: str(t.creatorId, 'me'),
    start_at: num(t.startAt),
    due_at: num(t.dueAt),
    all_day: bit(t.allDay),
    reminder_minutes: num(t.reminderMinutes),
    recurrence_freq: rec ? (rec.freq as string) : null,
    recurrence_interval: rec ? (interval != null && interval >= 1 ? interval : 1) : null,
    recurrence_weekdays: rec && Array.isArray(rec.byWeekday) ? JSON.stringify(rec.byWeekday.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)) : null,
    planned_for: typeof t.plannedFor === 'string' && DATE_KEY.test(t.plannedFor) ? t.plannedFor : null,
    estimate_min: num(t.estimateMin),
    position: num(t.position) ?? 0,
    completions: JSON.stringify(Array.isArray(t.completions) ? t.completions.filter((c) => num(c) != null) : []),
    source: strOrNull(t.source),
    extra: Object.keys(extra).length ? JSON.stringify(extra) : null,
    created_at: created,
    updated_at: num(t.updatedAt) ?? created,
    completed_at: num(t.completedAt),
    deleted_at: num(t.deletedAt),
  };
  const subtasks: SubtaskRow[] = [];
  const seenSub = new Set<string>();
  (Array.isArray(t.subtasks) ? t.subtasks : []).forEach((s, i) => {
    if (!isObj(s)) return;
    let sid = isId(s.id) ? s.id : `s${i}`;
    while (seenSub.has(sid)) sid = `${sid.slice(0, 60)}_${i}`;
    seenSub.add(sid);
    subtasks.push({ task_id: id, id: sid, title: str(s.title), done: bit(s.done), completed_at: num(s.completedAt), position: i });
  });
  const deps: DependencyRow[] = [];
  const seenDep = new Set<string>();
  for (const d of Array.isArray(t.dependsOn) ? t.dependsOn : []) {
    if (!isId(d) || d === id || seenDep.has(d)) continue;
    seenDep.add(d);
    deps.push({ task_id: id, depends_on_id: d, position: deps.length });
  }
  return { task, subtasks, deps };
}

/** Rebuild the client task from rows, in the field order of the client's Task type. */
export function rowsToTask(r: TaskRow, subtasks: SubtaskRow[], deps: DependencyRow[]): Json {
  const recurrence = r.recurrence_freq
    ? {
        freq: r.recurrence_freq,
        interval: r.recurrence_interval ?? 1,
        ...(r.recurrence_weekdays != null ? { byWeekday: JSON.parse(String(r.recurrence_weekdays)) as number[] } : {}),
      }
    : null;
  return {
    id: r.id,
    seq: r.seq,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    type: r.type,
    categoryId: r.category_id,
    assigneeId: r.assignee_id,
    creatorId: r.creator_id,
    startAt: r.start_at,
    dueAt: r.due_at,
    allDay: r.all_day === 1,
    reminderMinutes: r.reminder_minutes,
    recurrence,
    dependsOn: deps.map((d) => d.depends_on_id),
    subtasks: subtasks.map((s) => ({ id: s.id, title: s.title, done: s.done === 1, completedAt: s.completed_at })),
    plannedFor: r.planned_for,
    estimateMin: r.estimate_min,
    position: r.position,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    completedAt: r.completed_at,
    deletedAt: r.deleted_at,
    completions: JSON.parse(String(r.completions)) as number[],
    source: r.source,
    ...(r.extra ? (JSON.parse(String(r.extra)) as Json) : {}),
  };
}

export const DEFAULT_PREFERENCES = {
  theme: 'dark',
  weekStart: 1,
  defaultReminder: 30,
  dailyCapacityMin: 360,
  notify: { reminders: true, overdue: true, unblocked: true, browser: false },
  sidebarCollapsed: false,
};

export interface PreferencesRow {
  theme: string;
  week_start: 0 | 1;
  default_reminder_min: number;
  daily_capacity_min: number;
  notify_reminders: 0 | 1;
  notify_overdue: 0 | 1;
  notify_unblocked: 0 | 1;
  notify_browser: 0 | 1;
  sidebar_collapsed: 0 | 1;
}

const inRange = (v: unknown, min: number, max: number, fallback: number) => {
  const n = num(v);
  return n != null && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export function settingsToRow(s: unknown): PreferencesRow {
  const v = isObj(s) ? s : {};
  const n = isObj(v.notify) ? v.notify : {};
  const d = DEFAULT_PREFERENCES;
  return {
    theme: oneOf(v.theme, THEMES, d.theme),
    week_start: v.weekStart === 0 ? 0 : 1,
    default_reminder_min: inRange(v.defaultReminder, 0, 525_600, d.defaultReminder),
    daily_capacity_min: inRange(v.dailyCapacityMin, 0, 1440, d.dailyCapacityMin),
    notify_reminders: bit(n.reminders ?? d.notify.reminders),
    notify_overdue: bit(n.overdue ?? d.notify.overdue),
    notify_unblocked: bit(n.unblocked ?? d.notify.unblocked),
    notify_browser: bit(n.browser ?? d.notify.browser),
    sidebar_collapsed: bit(v.sidebarCollapsed),
  };
}

export function rowToSettings(r: PreferencesRow) {
  return {
    theme: r.theme,
    weekStart: r.week_start,
    defaultReminder: r.default_reminder_min,
    dailyCapacityMin: r.daily_capacity_min,
    notify: { reminders: r.notify_reminders === 1, overdue: r.notify_overdue === 1, unblocked: r.notify_unblocked === 1, browser: r.notify_browser === 1 },
    sidebarCollapsed: r.sidebar_collapsed === 1,
  };
}

export function categoriesToRows(list: unknown) {
  const out: { id: string; name: string; color: string; position: number }[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(list) ? list : []) {
    if (!isObj(c) || !isId(c.id) || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({ id: c.id, name: str(c.name).slice(0, 200), color: oneOf(c.color, COLORS, 'gray'), position: out.length });
  }
  return out;
}

/* ---------------- Validation of client change sets ---------------- */

export interface ChangeSet {
  state?: unknown;
  upserts?: unknown;
  deletes?: unknown;
}

export interface Changes {
  state: Json | null;
  upserts: Json[];
  deletes: string[];
}

/** Check a change set from the client. Returns an error message, or the cleaned-up changes. */
export function validateChanges(body: ChangeSet | null): string | Changes {
  if (!body || typeof body !== 'object') return 'Send a JSON body.';
  const upsertsIn = body.upserts ?? [];
  const deletesIn = body.deletes ?? [];
  if (!Array.isArray(upsertsIn) || !Array.isArray(deletesIn)) return 'upserts and deletes must be arrays.';
  if (upsertsIn.length + deletesIn.length > DATA_LIMITS.maxChangesPerRequest) return `Send at most ${DATA_LIMITS.maxChangesPerRequest} changes per request.`;
  let state: Json | null = null;
  if (body.state !== undefined) {
    if (!isObj(body.state)) return 'state must be an object.';
    if (JSON.stringify(body.state).length > DATA_LIMITS.maxStateBytes) return 'Workspace data is too large.';
    state = body.state;
  }
  const upserts: Json[] = [];
  const seen = new Set<string>();
  for (const t of upsertsIn) {
    if (!isObj(t) || !isId(t.id)) return 'Each task needs a valid id.';
    if (JSON.stringify(t).length > DATA_LIMITS.maxTaskBytes) return 'A task is too large. Shorten its description or subtasks.';
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    upserts.push(t);
  }
  const deletes: string[] = [];
  for (const id of deletesIn) {
    if (!isId(id)) return 'Invalid task id in deletes.';
    deletes.push(id);
  }
  return { state, upserts, deletes };
}

/* ---------------- SQL ---------------- */

const json = (c: string) => `json_extract(value, '$.${c}')`;
const changed = (table: string, cols: readonly string[]) => cols.map((c) => `${table}.${c} IS NOT excluded.${c}`).join(' OR ');

const TASK_UPDATABLE = TASK_COLUMNS.filter((c) => c !== 'id');
const SQL = {
  upsertTasks: `INSERT INTO tasks (user_id, ${TASK_COLUMNS.join(', ')}, synced_at)
    SELECT ?1, ${TASK_COLUMNS.map(json).join(', ')}, ?3 FROM json_each(?2) WHERE true
    ON CONFLICT (user_id, id) DO UPDATE SET ${TASK_UPDATABLE.map((c) => `${c} = excluded.${c}`).join(', ')}, synced_at = excluded.synced_at
    WHERE ${changed('tasks', TASK_UPDATABLE)}`,
  deleteStaleSubtasks: `DELETE FROM subtasks WHERE user_id = ?1 AND task_id IN (SELECT value FROM json_each(?2))
    AND NOT EXISTS (SELECT 1 FROM json_each(?3) j WHERE json_extract(j.value, '$.task_id') = subtasks.task_id AND json_extract(j.value, '$.id') = subtasks.id)`,
  upsertSubtasks: `INSERT INTO subtasks (user_id, task_id, id, title, done, completed_at, position)
    SELECT ?1, ${['task_id', 'id', 'title', 'done', 'completed_at', 'position'].map(json).join(', ')} FROM json_each(?2) WHERE true
    ON CONFLICT (user_id, task_id, id) DO UPDATE SET title = excluded.title, done = excluded.done, completed_at = excluded.completed_at, position = excluded.position
    WHERE ${changed('subtasks', ['title', 'done', 'completed_at', 'position'])}`,
  deleteStaleDeps: `DELETE FROM task_dependencies WHERE user_id = ?1 AND task_id IN (SELECT value FROM json_each(?2))
    AND NOT EXISTS (SELECT 1 FROM json_each(?3) j WHERE json_extract(j.value, '$.task_id') = task_dependencies.task_id AND json_extract(j.value, '$.depends_on_id') = task_dependencies.depends_on_id)`,
  upsertDeps: `INSERT INTO task_dependencies (user_id, task_id, depends_on_id, position)
    SELECT ?1, ${['task_id', 'depends_on_id', 'position'].map(json).join(', ')} FROM json_each(?2) WHERE true
    ON CONFLICT (user_id, task_id, depends_on_id) DO UPDATE SET position = excluded.position WHERE task_dependencies.position IS NOT excluded.position`,
  /** Subtasks and dependencies go with their task (ON DELETE CASCADE). */
  deleteTasks: 'DELETE FROM tasks WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))',
  upsertPreferences: `INSERT INTO user_preferences (user_id, theme, week_start, default_reminder_min, daily_capacity_min, notify_reminders,
      notify_overdue, notify_unblocked, notify_browser, sidebar_collapsed, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
    ON CONFLICT (user_id) DO UPDATE SET theme = excluded.theme, week_start = excluded.week_start, default_reminder_min = excluded.default_reminder_min,
      daily_capacity_min = excluded.daily_capacity_min, notify_reminders = excluded.notify_reminders, notify_overdue = excluded.notify_overdue,
      notify_unblocked = excluded.notify_unblocked, notify_browser = excluded.notify_browser, sidebar_collapsed = excluded.sidebar_collapsed,
      updated_at = excluded.updated_at
    WHERE ${changed('user_preferences', ['theme', 'week_start', 'default_reminder_min', 'daily_capacity_min', 'notify_reminders', 'notify_overdue', 'notify_unblocked', 'notify_browser', 'sidebar_collapsed'])}`,
  deleteStaleCategories: 'DELETE FROM categories WHERE user_id = ?1 AND id NOT IN (SELECT json_extract(value, \'$.id\') FROM json_each(?2))',
  upsertCategories: `INSERT INTO categories (user_id, id, name, color, position, created_at, updated_at)
    SELECT ?1, ${['id', 'name', 'color', 'position'].map(json).join(', ')}, ?3, ?3 FROM json_each(?2) WHERE true
    ON CONFLICT (user_id, id) DO UPDATE SET name = excluded.name, color = excluded.color, position = excluded.position, updated_at = excluded.updated_at
    WHERE ${changed('categories', ['name', 'color', 'position'])}`,
  upsertState: `INSERT INTO user_state (user_id, data, updated_at) VALUES (?1, ?2, ?3)
    ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at WHERE user_state.data IS NOT excluded.data`,
};

/** Group tasks so each bound JSON parameter stays small; a task's subtasks and dependencies stay with it. */
function chunkTasks(rows: ReturnType<typeof taskToRows>[]) {
  const chunks: (typeof rows)[] = [];
  let current: typeof rows = [];
  let size = 0;
  for (const r of rows) {
    const bytes = JSON.stringify(r).length;
    if (current.length && size + bytes > PARAM_BYTES) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(r);
    size += bytes;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/** The remainder of the workspace that has no table of its own yet. */
function metaOf(state: Json): Json {
  const { tasks: _t, categories: _c, settings: _s, ...rest } = state;
  return rest;
}

/** Build the write statements for a change set. All of them run in one batch (one transaction). */
function writeStatements(d: D1Database, userId: string, changes: Changes, t: number): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (const chunk of chunkTasks(changes.upserts.map((task) => taskToRows(task, t)))) {
    const ids = JSON.stringify(chunk.map((r) => r.task.id));
    const subtasks = JSON.stringify(chunk.flatMap((r) => r.subtasks));
    const deps = JSON.stringify(chunk.flatMap((r) => r.deps));
    statements.push(
      d.prepare(SQL.upsertTasks).bind(userId, JSON.stringify(chunk.map((r) => r.task)), t),
      d.prepare(SQL.deleteStaleSubtasks).bind(userId, ids, subtasks),
      d.prepare(SQL.upsertSubtasks).bind(userId, subtasks),
      d.prepare(SQL.deleteStaleDeps).bind(userId, ids, deps),
      d.prepare(SQL.upsertDeps).bind(userId, deps),
    );
  }
  if (changes.deletes.length) statements.push(d.prepare(SQL.deleteTasks).bind(userId, JSON.stringify(changes.deletes)));
  if (changes.state) {
    const p = settingsToRow(changes.state.settings);
    const categories = JSON.stringify(categoriesToRows(changes.state.categories));
    statements.push(
      d
        .prepare(SQL.upsertPreferences)
        .bind(userId, p.theme, p.week_start, p.default_reminder_min, p.daily_capacity_min, p.notify_reminders, p.notify_overdue, p.notify_unblocked, p.notify_browser, p.sidebar_collapsed, t),
      d.prepare(SQL.deleteStaleCategories).bind(userId, categories),
      d.prepare(SQL.upsertCategories).bind(userId, categories, t),
      d.prepare(SQL.upsertState).bind(userId, JSON.stringify(metaOf(changes.state)), t),
    );
  }
  return statements;
}

/* ---------------- Legacy JSON storage (user_tasks + user_state) ---------------- */

/** Users whose workspace is known to be in the normalised tables, per isolate. Saves a lookup on each save. */
const migrated = new Set<string>();

/**
 * Copy a workspace stored by the previous version (one JSON blob per task in user_tasks, settings and
 * categories inside user_state) into the normalised tables, in one transaction. user_tasks is left as is
 * (read-only backup until a later phase drops it). A user_preferences row marks the user as migrated.
 */
async function migrateLegacy(d: D1Database, userId: string, stateJson: string): Promise<void> {
  let state: Json;
  try {
    const parsed = JSON.parse(stateJson) as unknown;
    state = isObj(parsed) ? parsed : {};
  } catch {
    state = {};
  }
  const rows = await d.prepare('SELECT data FROM user_tasks WHERE user_id = ?').bind(userId).all<{ data: string }>();
  const upserts: Json[] = [];
  for (const r of rows.results) {
    try {
      const task = JSON.parse(r.data) as unknown;
      if (isObj(task) && isId(task.id)) upserts.push(task);
    } catch {
      /* Skip unreadable rows; the original stays in user_tasks. */
    }
  }
  await d.batch(writeStatements(d, userId, { state, upserts, deletes: [] }, now()));
}

/**
 * Make sure a user's legacy data, if any, has been moved before applying new changes.
 * Returns false when the user has no saved workspace yet (their first upload), so it isn't recorded as history.
 */
async function ensureMigrated(d: D1Database, userId: string): Promise<boolean> {
  if (migrated.has(userId)) return true;
  const [prefs, legacy] = await d.batch<{ data?: string }>([
    d.prepare('SELECT 1 AS ok FROM user_preferences WHERE user_id = ?').bind(userId),
    d.prepare('SELECT data FROM user_state WHERE user_id = ?').bind(userId),
  ]);
  const legacyData = legacy?.results[0]?.data;
  if (!prefs?.results.length && legacyData !== undefined) await migrateLegacy(d, userId, legacyData);
  if (!prefs?.results.length && legacyData === undefined) return false;
  if (migrated.size > 10_000) migrated.clear();
  migrated.add(userId);
  return true;
}

/* ---------------- Public API ---------------- */

async function readAll(d: D1Database, userId: string) {
  const [prefs, state, categories, tasks, subtasks, deps] = await d.batch([
    d.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(userId),
    d.prepare('SELECT data FROM user_state WHERE user_id = ?').bind(userId),
    d.prepare('SELECT id, name, color FROM categories WHERE user_id = ? ORDER BY position').bind(userId),
    d.prepare(`SELECT ${TASK_COLUMNS.join(', ')} FROM tasks WHERE user_id = ?`).bind(userId),
    d.prepare('SELECT task_id, id, title, done, completed_at, position FROM subtasks WHERE user_id = ? ORDER BY task_id, position').bind(userId),
    d.prepare('SELECT task_id, depends_on_id, position FROM task_dependencies WHERE user_id = ? ORDER BY task_id, position').bind(userId),
  ]);
  return {
    prefs: prefs?.results[0] as PreferencesRow | undefined,
    stateData: (state?.results[0] as { data: string } | undefined)?.data,
    categories: (categories?.results ?? []) as Json[],
    tasks: (tasks?.results ?? []) as TaskRow[],
    subtasks: (subtasks?.results ?? []) as SubtaskRow[],
    deps: (deps?.results ?? []) as DependencyRow[],
  };
}

export async function loadUserData(userId: string): Promise<StoredData> {
  const d = await db();
  let r = await readAll(d, userId);
  if (!r.prefs && r.stateData !== undefined) {
    await migrateLegacy(d, userId, r.stateData);
    r = await readAll(d, userId);
  }
  if (!r.prefs) return { exists: false, state: null, tasks: [] };
  migrated.add(userId);
  const group = <T extends { task_id: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) m.set(x.task_id, [...(m.get(x.task_id) ?? []), x]);
    return m;
  };
  const subs = group(r.subtasks);
  const deps = group(r.deps);
  let meta: Json = {};
  try {
    const parsed = r.stateData ? (JSON.parse(r.stateData) as unknown) : {};
    if (isObj(parsed)) meta = metaOf(parsed);
  } catch {
    /* Start from an empty workspace remainder. */
  }
  // Reminder bookkeeping is keyed by task id; drop entries for tasks that no longer exist (e.g. purged from trash).
  const live = new Set(r.tasks.map((t) => String(t.id)));
  for (const key of ['sentReminders', 'sentOverdue']) {
    const map = meta[key];
    if (isObj(map)) meta[key] = Object.fromEntries(Object.entries(map).filter(([id]) => live.has(id)));
  }
  return {
    exists: true,
    state: { ...meta, categories: r.categories, settings: rowToSettings(r.prefs) },
    tasks: r.tasks.map((t) => rowsToTask(t, subs.get(String(t.id)) ?? [], deps.get(String(t.id)) ?? [])),
  };
}

/** Apply validated changes in one transaction, with their history. Last write wins per task. Returns an error message if refused. */
export async function saveChanges(userId: string, changes: Changes): Promise<string | null> {
  const d = await db();
  const hasWorkspace = await ensureMigrated(d, userId);
  const t = now();
  // The stored versions of every task touched: needed for history, and to count new tasks against the limit.
  const ids = [...changes.upserts.map((u) => u.id as string), ...changes.deletes];
  const prev = new Map<string, PrevTask>();
  if (ids.length) {
    const rows = await d.prepare(`SELECT ${PREV_COLUMNS} FROM tasks WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`).bind(userId, JSON.stringify(ids)).all<PrevTask>();
    for (const r of rows.results) prev.set(r.id, r);
  }
  const added = changes.upserts.filter((u) => !prev.has(u.id as string)).length;
  if (added > changes.deletes.length) {
    const total = await d.prepare('SELECT COUNT(*) AS n FROM tasks WHERE user_id = ?').bind(userId).first<{ n: number }>();
    if ((total?.n ?? 0) + added - changes.deletes.length > DATA_LIMITS.maxTasks)
      return `You’ve reached the limit of ${DATA_LIMITS.maxTasks.toLocaleString('en')} tasks. Permanently delete some from Trash first.`;
  }
  const diff: Diff = emptyDiff();
  if (hasWorkspace) {
    for (const u of changes.upserts) {
      const { task } = taskToRows(u, t);
      const seriesId = typeof u.seriesId === 'string' && ID.test(u.seriesId) ? u.seriesId : null;
      diffTask(prev.get(u.id as string), { ...(task as unknown as PrevTask), seriesId }, t, diff);
    }
    for (const id of changes.deletes) if (prev.has(id)) diff.events.push(purgedEvent(id, t));
  }
  const statements = [...writeStatements(d, userId, changes, t), ...historyStatements(d, userId, diff, t)];
  if (statements.length) await d.batch(statements);
  return null;
}
