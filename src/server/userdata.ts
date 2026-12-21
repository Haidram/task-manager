import { db, now } from './db';
import { type Diff, diffTask, emptyDiff, historyStatements, type PrevTask, purgedEvent, RECENT_EVENTS_SQL, type StoredEvent, UNDO_WINDOW_MS } from './history';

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
  /** Task id → the server version the client's copy is based on (from a previous load or save). */
  bases?: unknown;
}

export interface Changes {
  state: Json | null;
  upserts: Json[];
  deletes: string[];
  bases: Record<string, number>;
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
  const bases: Record<string, number> = {};
  if (body.bases !== undefined) {
    if (!isObj(body.bases)) return 'bases must be an object.';
    for (const [id, v] of Object.entries(body.bases)) if (isId(id) && Number.isSafeInteger(v) && (v as number) >= 0 && seen.has(id)) bases[id] = v as number;
  }
  return { state, upserts, deletes, bases };
}

/* ---------------- SQL ---------------- */

const json = (c: string) => `json_extract(value, '$.${c}')`;
const changed = (table: string, cols: readonly string[]) => cols.map((c) => `${table}.${c} IS NOT excluded.${c}`).join(' OR ');

const TASK_UPDATABLE = TASK_COLUMNS.filter((c) => c !== 'id');
/**
 * Columns with an index (migrations 0005–0006). Assigning one in an UPDATE rewrites its index entry even when the
 * value is the same (measured: 3 rows written instead of 1), so updates list them only when they changed.
 */
const INDEXED = ['created_at', 'due_at', 'completed_at', 'deleted_at'] as const;
const PLAIN = TASK_UPDATABLE.filter((c) => !(INDEXED as readonly string[]).includes(c));

/**
 * ?1 user, ?2 JSON rows of existing tasks. The insert never happens (the row exists); its ON CONFLICT update is a
 * primary-key seek per row, and lists only the plain columns and the given indexed ones, so the write is one row plus
 * the index entries that really changed. (UPDATE … FROM json_each made the planner scan the user's tasks.)
 */
function updateTasksSql(indexed: readonly string[]) {
  const set = [...PLAIN, ...indexed].map((c) => `${c} = excluded.${c}`).join(', ');
  return `INSERT INTO tasks (user_id, ${TASK_COLUMNS.join(', ')}, synced_at)
    SELECT ?1, ${TASK_COLUMNS.map((c) => `json_extract(value, '$.${c}')`).join(', ')}, (SELECT version FROM sync_state WHERE user_id = ?1) FROM json_each(?2) WHERE true
    ON CONFLICT (user_id, id) DO UPDATE SET ${set}, synced_at = excluded.synced_at`;
}

const SQL = {
  /** Unchanged tasks are filtered out before this runs, so every row written is a real change. */
  upsertTasks: `INSERT INTO tasks (user_id, ${TASK_COLUMNS.join(', ')}, synced_at)
    SELECT ?1, ${TASK_COLUMNS.map(json).join(', ')}, (SELECT version FROM sync_state WHERE user_id = ?1) FROM json_each(?2) WHERE true
    ON CONFLICT (user_id, id) DO UPDATE SET ${TASK_UPDATABLE.map((c) => `${c} = excluded.${c}`).join(', ')}, synced_at = excluded.synced_at`,
  /** First statement of every save that changes something: one new version, and the task counter moves by ?2. */
  bumpVersion: `INSERT INTO sync_state (user_id, version, task_count) VALUES (?1, 1, MAX(0, ?2))
    ON CONFLICT (user_id) DO UPDATE SET version = version + 1, task_count = MAX(0, task_count + ?2) RETURNING version`,
  /** Re-created (e.g. an undone permanent delete) tasks are no longer deleted. */
  clearTombstones: 'DELETE FROM task_tombstones WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))',
  addTombstones: `INSERT INTO task_tombstones (user_id, id, version, deleted_at)
    SELECT ?1, value, (SELECT version FROM sync_state WHERE user_id = ?1), ?3 FROM json_each(?2) WHERE true
    ON CONFLICT (user_id, id) DO UPDATE SET version = excluded.version, deleted_at = excluded.deleted_at`,
  /** ?2 = [[task_id, id], …]: exact keys computed from the stored rows, deleted by primary key. */
  deleteSubtasks: `DELETE FROM subtasks WHERE user_id = ?1
    AND (task_id, id) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2))`,
  upsertSubtasks: `INSERT INTO subtasks (user_id, task_id, id, title, done, completed_at, position)
    SELECT ?1, ${['task_id', 'id', 'title', 'done', 'completed_at', 'position'].map(json).join(', ')} FROM json_each(?2) WHERE true
    ON CONFLICT (user_id, task_id, id) DO UPDATE SET title = excluded.title, done = excluded.done, completed_at = excluded.completed_at, position = excluded.position
    WHERE ${changed('subtasks', ['title', 'done', 'completed_at', 'position'])}`,
  deleteDeps: `DELETE FROM task_dependencies WHERE user_id = ?1
    AND (task_id, depends_on_id) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2))`,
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

/** `changed`: for an existing task, which indexed columns differ from the stored row. */
type TaskRows = ReturnType<typeof taskToRows> & { isNew: boolean; changed?: string[] };

/** Group tasks so each bound JSON parameter stays small; a task's subtasks and dependencies stay with it. */
function chunkTasks(rows: TaskRows[]) {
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

interface Writes {
  state: Json | null;
  /** Tasks to write. `subtasks`/`deps` hold only the child rows to insert or update (empty when unchanged). */
  rows: TaskRows[];
  /** Child rows to delete, by key. */
  staleSubtasks: [string, string][];
  staleDeps: [string, string][];
  deletes: string[];
}

/**
 * Build the write statements for a change set. All of them run in one batch (one transaction). The first one bumps
 * the user's sync version (RETURNING it) and moves the task counter by `net`. Every statement touches only rows that
 * change, by primary key, so a save's cost is proportional to what changed.
 */
function writeStatements(d: D1Database, userId: string, w: Writes, t: number, net: number): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [d.prepare(SQL.bumpVersion).bind(userId, net)];
  for (const chunk of chunkTasks(w.rows)) {
    const added = chunk.filter((r) => r.isNew);
    if (added.length) statements.push(d.prepare(SQL.upsertTasks).bind(userId, JSON.stringify(added.map((r) => r.task))));
    // Existing tasks, grouped by which indexed columns changed (usually one or two groups).
    const groups = new Map<string, TaskRows[]>();
    for (const r of chunk) {
      if (r.isNew) continue;
      const key = (r.changed ?? [...INDEXED]).join(',');
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    for (const [key, list] of groups) statements.push(d.prepare(updateTasksSql(key ? key.split(',') : [])).bind(userId, JSON.stringify(list.map((r) => r.task))));
    const fresh = added.map((r) => r.task.id);
    if (fresh.length) statements.push(d.prepare(SQL.clearTombstones).bind(userId, JSON.stringify(fresh)));
    const subtasks = chunk.flatMap((r) => r.subtasks);
    const deps = chunk.flatMap((r) => r.deps);
    if (subtasks.length) statements.push(d.prepare(SQL.upsertSubtasks).bind(userId, JSON.stringify(subtasks)));
    if (deps.length) statements.push(d.prepare(SQL.upsertDeps).bind(userId, JSON.stringify(deps)));
  }
  if (w.staleSubtasks.length) statements.push(d.prepare(SQL.deleteSubtasks).bind(userId, JSON.stringify(w.staleSubtasks)));
  if (w.staleDeps.length) statements.push(d.prepare(SQL.deleteDeps).bind(userId, JSON.stringify(w.staleDeps)));
  if (w.deletes.length) {
    const ids = JSON.stringify(w.deletes);
    statements.push(d.prepare(SQL.addTombstones).bind(userId, ids, t), d.prepare(SQL.deleteTasks).bind(userId, ids));
  }
  if (w.state) {
    const p = settingsToRow(w.state.settings);
    const categories = JSON.stringify(categoriesToRows(w.state.categories));
    statements.push(
      d
        .prepare(SQL.upsertPreferences)
        .bind(userId, p.theme, p.week_start, p.default_reminder_min, p.daily_capacity_min, p.notify_reminders, p.notify_overdue, p.notify_unblocked, p.notify_browser, p.sidebar_collapsed, t),
      d.prepare(SQL.deleteStaleCategories).bind(userId, categories),
      d.prepare(SQL.upsertCategories).bind(userId, categories, t),
      d.prepare(SQL.upsertState).bind(userId, JSON.stringify(metaOf(w.state)), t),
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
  const legacy = await d.prepare('SELECT data FROM user_tasks WHERE user_id = ?').bind(userId).all<{ data: string }>();
  const upserts: Json[] = [];
  for (const r of legacy.results) {
    try {
      const task = JSON.parse(r.data) as unknown;
      if (isObj(task) && isId(task.id)) upserts.push(task);
    } catch {
      /* Skip unreadable rows; the original stays in user_tasks. */
    }
  }
  const t = now();
  const rows = upserts.map((u) => ({ ...taskToRows(u, t), isNew: true }));
  await d.batch(writeStatements(d, userId, { state, rows, staleSubtasks: [], staleDeps: [], deletes: [] }, t, upserts.length));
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

/* ---------------- Reading ---------------- */

/** Tasks per page of a full sync: keeps each response (and the Worker CPU to build it) small. */
export const PAGE_SIZE = 250;

type Row = Record<string, unknown>;
const rowsOf = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];

function group<T extends { task_id: string }>(list: T[], sortBy?: (a: T, b: T) => number) {
  const m = new Map<string, T[]>();
  for (const x of list) m.set(x.task_id, [...(m.get(x.task_id) ?? []), x]);
  if (sortBy) for (const v of m.values()) v.sort(sortBy);
  return m;
}

/**
 * Subtasks and dependencies of the given tasks, sorted here rather than in SQL (a sort costs D1 reads too).
 * `range`: the ids are a contiguous page in id order, so one primary-key range covers exactly their children
 * without reading the id list.
 */
async function childrenOf(d: D1Database, userId: string, ids: string[], range = false) {
  if (!ids.length) return { subs: new Map<string, SubtaskRow[]>(), deps: new Map<string, DependencyRow[]>() };
  const where = range ? 'task_id >= ?2 AND task_id <= ?3' : 'task_id IN (SELECT value FROM json_each(?2))';
  const params = range ? [userId, ids[0], ids[ids.length - 1]] : [userId, JSON.stringify(ids)];
  const [subs, deps] = await d.batch([
    d.prepare(`SELECT task_id, id, title, done, completed_at, position FROM subtasks WHERE user_id = ?1 AND ${where}`).bind(...params),
    d.prepare(`SELECT task_id, depends_on_id, position FROM task_dependencies WHERE user_id = ?1 AND ${where}`).bind(...params),
  ]);
  const byPos = (a: { position: number }, b: { position: number }) => a.position - b.position;
  return { subs: group(rowsOf<SubtaskRow>(subs), byPos), deps: group(rowsOf<DependencyRow>(deps), byPos) };
}

function toTasks(rows: (TaskRow & { synced_at: number })[], c: Awaited<ReturnType<typeof childrenOf>>) {
  const versions: Record<string, number> = {};
  const tasks = rows.map((r) => {
    versions[String(r.id)] = Number(r.synced_at);
    return rowsToTask(r, c.subs.get(String(r.id)) ?? [], c.deps.get(String(r.id)) ?? []);
  });
  return { tasks, versions };
}

function metaState(prefs: PreferencesRow, stateData: string | undefined, categories: Json[]): Json {
  let meta: Json = {};
  try {
    const parsed = stateData ? (JSON.parse(stateData) as unknown) : {};
    if (isObj(parsed)) meta = metaOf(parsed);
  } catch {
    /* Start from an empty workspace remainder. */
  }
  return { ...meta, categories, settings: rowToSettings(prefs) };
}

const TASK_SELECT = `SELECT ${TASK_COLUMNS.join(', ')}, synced_at FROM tasks`;
const META_SQL = {
  sync: 'SELECT version, task_count, pruned_version FROM sync_state WHERE user_id = ?',
  prefs: 'SELECT * FROM user_preferences WHERE user_id = ?',
  state: 'SELECT data FROM user_state WHERE user_id = ?',
  categories: 'SELECT id, name, color FROM categories WHERE user_id = ? ORDER BY position',
};

export interface SyncPage {
  exists: boolean;
  /** Sync version the page was read at. Use the first page's as the cursor for later incremental syncs. */
  version: number;
  /** Workspace settings, categories and the rest: first page only. */
  state?: Json | null;
  tasks: Json[];
  /** Task id → server version of that task (the base for the next edit). */
  versions: Record<string, number>;
  /** Pass as `after` for the next page; null on the last one. */
  next: string | null;
}

/** One page of a full sync, in primary-key order (no sort, no scan beyond the page). */
export async function readPage(userId: string, after: string | null, limit = PAGE_SIZE): Promise<SyncPage> {
  const d = await db();
  const pageSql = d.prepare(`${TASK_SELECT} WHERE user_id = ?1 AND id > ?2 ORDER BY id LIMIT ?3`).bind(userId, after ?? '', limit);
  let version = 0;
  let state: Json | null | undefined;
  let rows: (TaskRow & { synced_at: number })[];
  if (after == null) {
    let r = await d.batch([d.prepare(META_SQL.sync).bind(userId), d.prepare(META_SQL.prefs).bind(userId), d.prepare(META_SQL.state).bind(userId), d.prepare(META_SQL.categories).bind(userId), pageSql]);
    const legacy = rowsOf<{ data: string }>(r[2])[0]?.data;
    if (!rowsOf(r[1]).length && legacy !== undefined) {
      await migrateLegacy(d, userId, legacy);
      r = await d.batch([d.prepare(META_SQL.sync).bind(userId), d.prepare(META_SQL.prefs).bind(userId), d.prepare(META_SQL.state).bind(userId), d.prepare(META_SQL.categories).bind(userId), pageSql]);
    }
    const prefs = rowsOf<PreferencesRow>(r[1])[0];
    if (!prefs) return { exists: false, version: Number(rowsOf<Row>(r[0])[0]?.version ?? 0), state: null, tasks: [], versions: {}, next: null };
    migrated.add(userId);
    version = Number(rowsOf<Row>(r[0])[0]?.version ?? 0);
    state = metaState(prefs, rowsOf<{ data: string }>(r[2])[0]?.data, rowsOf<Json>(r[3]));
    rows = rowsOf(r[4]);
  } else {
    const [v, page] = await d.batch([d.prepare(META_SQL.sync).bind(userId), pageSql]);
    version = Number(rowsOf<Row>(v)[0]?.version ?? 0);
    rows = rowsOf(page);
  }
  const { tasks, versions } = toTasks(rows, await childrenOf(d, userId, rows.map((r) => String(r.id)), true));
  return { exists: true, version, ...(state !== undefined ? { state } : {}), tasks, versions, next: rows.length === limit ? String(rows[rows.length - 1]?.id) : null };
}

export type SyncChanges =
  | { unchanged: true; version: number }
  | { reset: true; version: number }
  | { version: number; state: Json | null; tasks: Json[]; versions: Record<string, number>; deleted: string[] };

/**
 * What changed since sync version `since`. When nothing did, this costs one row read. Otherwise it reads the
 * workspace settings, scans the user's task rows for synced_at > since, and fetches only the changed tasks' children.
 */
export async function readChanges(userId: string, since: number): Promise<SyncChanges> {
  const d = await db();
  const head = rowsOf<{ version: number; pruned_version: number }>(await d.prepare(META_SQL.sync).bind(userId).all())[0];
  const version = Number(head?.version ?? 0);
  if (version <= since) return { unchanged: true, version };
  if (since < Number(head?.pruned_version ?? 0)) return { reset: true, version };
  const [v, prefs, st, cats, rows, gone] = await d.batch([
    d.prepare(META_SQL.sync).bind(userId),
    d.prepare(META_SQL.prefs).bind(userId),
    d.prepare(META_SQL.state).bind(userId),
    d.prepare(META_SQL.categories).bind(userId),
    d.prepare(`${TASK_SELECT} WHERE user_id = ?1 AND synced_at > ?2`).bind(userId, since),
    d.prepare('SELECT id FROM task_tombstones WHERE user_id = ?1 AND version > ?2').bind(userId, since),
  ]);
  const p = rowsOf<PreferencesRow>(prefs)[0];
  const changed = rowsOf<TaskRow & { synced_at: number }>(rows);
  const { tasks, versions } = toTasks(changed, await childrenOf(d, userId, changed.map((r) => String(r.id))));
  const live = new Set(Object.keys(versions));
  return {
    version: Number(rowsOf<Row>(v)[0]?.version ?? version),
    state: p ? metaState(p, rowsOf<{ data: string }>(st)[0]?.data, rowsOf<Json>(cats)) : null,
    tasks,
    versions,
    deleted: rowsOf<{ id: string }>(gone)
      .map((r) => r.id)
      .filter((id) => !live.has(id)),
  };
}

/** The whole workspace (all pages). Used by tests and the legacy path; the app syncs page by page. */
export async function loadUserData(userId: string): Promise<StoredData> {
  const first = await readPage(userId, null);
  if (!first.exists) return { exists: false, state: null, tasks: [] };
  const tasks = [...first.tasks];
  for (let next = first.next; next; ) {
    const page = await readPage(userId, next);
    tasks.push(...page.tasks);
    next = page.next;
  }
  const meta = { ...(first.state ?? {}) };
  // Reminder bookkeeping is keyed by task id; drop entries for tasks that no longer exist (e.g. purged from trash).
  const live = new Set(tasks.map((t) => String(t.id)));
  for (const key of ['sentReminders', 'sentOverdue']) {
    const map = meta[key];
    if (isObj(map)) meta[key] = Object.fromEntries(Object.entries(map).filter(([id]) => live.has(id)));
  }
  return { exists: true, state: meta, tasks };
}

/* ---------------- Saving ---------------- */

export interface SaveResult {
  error: string | null;
  /** The user's sync version after this save. Unchanged when the save changed nothing. */
  version: number;
  /** True when this save created `version` and nothing else was saved since `version - 1`. */
  bumped: boolean;
  /** Tasks where another device's newer edit was kept: the server's copy and its version. */
  conflicts: { task: Json; version: number }[];
  /**
   * Tasks this save tried to edit that were permanently deleted after the client's copy (it sent a base version, so
   * the server had the task, and it no longer exists). Not written; the client drops them.
   */
  gone: string[];
}

const sameRow = (a: Row, b: Row) => TASK_COLUMNS.every((c) => (a[c] ?? null) === (b[c] ?? null));
const sameList = <T extends Row>(a: T[], b: T[], cols: string[]) => a.length === b.length && a.every((x, i) => cols.every((c) => (x[c] ?? null) === ((b[i] as Row)[c] ?? null)));
const SUB_COLS = ['id', 'title', 'done', 'completed_at', 'position'];
const DEP_COLS = ['depends_on_id', 'position'];

/**
 * Apply validated changes in one transaction, with their history.
 *
 * - Tasks identical to the stored copy (including subtasks and dependencies) are skipped: no writes, no new version.
 * - Conflicts: when the client says which server version its copy is based on (`bases`) and the stored task has
 *   changed since, the edit with the later `updatedAt` wins. A losing edit is not written; the stored copy is
 *   returned so the client can take it. Clients that send no base keep the old last-write-wins behaviour.
 * - Permanent deletes leave a tombstone so other devices drop the task. Re-uploading it without a base (undo on the
 *   device that deleted it, which drops its base when the delete is saved) clears the tombstone. An upload *with* a
 *   base for a task that no longer exists is a stale edit from a device that missed the delete: it is refused and
 *   reported in `gone`. This needs no tombstone, so it also holds after tombstones expire (90 days).
 */
export async function saveChangesDetailed(userId: string, changes: Changes): Promise<SaveResult> {
  const d = await db();
  const hasWorkspace = await ensureMigrated(d, userId);
  const t = now();
  const upIds = changes.upserts.map((u) => u.id as string);
  const ids = [...upIds, ...changes.deletes];
  const idsJson = JSON.stringify(ids);
  const upJson = JSON.stringify(upIds);
  // One round trip for everything the decision needs: counters, the stored tasks and children, recent events.
  const reads = [d.prepare(META_SQL.sync).bind(userId)];
  if (ids.length) {
    reads.push(
      d.prepare(`${TASK_SELECT} WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`).bind(userId, idsJson),
      d.prepare('SELECT task_id, id, title, done, completed_at, position FROM subtasks WHERE user_id = ?1 AND task_id IN (SELECT value FROM json_each(?2))').bind(userId, upJson),
      d.prepare('SELECT task_id, depends_on_id, position FROM task_dependencies WHERE user_id = ?1 AND task_id IN (SELECT value FROM json_each(?2))').bind(userId, upJson),
      d.prepare(RECENT_EVENTS_SQL).bind(userId, t - UNDO_WINDOW_MS),
    );
  }
  const [head, prevRes, subRes, depRes, recentRes] = await d.batch(reads);
  const sync = rowsOf<{ version: number; task_count: number }>(head)[0];
  const version0 = Number(sync?.version ?? 0);
  const prev = new Map(rowsOf<TaskRow & { synced_at: number }>(prevRes).map((r) => [String(r.id), r]));
  const byPos = (a: { position: number }, b: { position: number }) => a.position - b.position;
  const prevSubs = group(rowsOf<SubtaskRow>(subRes), byPos);
  const prevDeps = group(rowsOf<DependencyRow>(depRes), byPos);

  const accepted: Json[] = [];
  const rows: TaskRows[] = [];
  const staleSubtasks: [string, string][] = [];
  const staleDeps: [string, string][] = [];
  const conflicts: SaveResult['conflicts'] = [];
  const gone: string[] = [];
  const sources = changes.upserts.filter((u) => !prev.has(u.id as string) && typeof u.source === 'string' && u.source.startsWith('calendar:')).map((u) => u.source);
  const linked = sources.length ? await d.prepare(`${TASK_SELECT} WHERE user_id = ?1 AND source LIKE 'calendar:%' AND source IN (SELECT value FROM json_each(?2))`).bind(userId, JSON.stringify(sources)).all<TaskRow & { synced_at: number }>() : null;
  const seenSources = new Set((linked?.results ?? []).map((r) => r.source));
  for (const u of changes.upserts) {
    const id = u.id as string;
    const old = prev.get(id);
    if (!old && typeof u.source === 'string' && u.source.startsWith('calendar:')) {
      if (seenSources.has(u.source)) { gone.push(id); continue; }
      seenSources.add(u.source);
    }
    if (!old && changes.bases[id] !== undefined) {
      gone.push(id);
      continue;
    }
    const next = taskToRows(u, t);
    if (!old) {
      accepted.push(u);
      rows.push({ ...next, isNew: true });
      continue;
    }
    const oldSubs = prevSubs.get(id) ?? [];
    const oldDeps = prevDeps.get(id) ?? [];
    const subsSame = sameList(next.subtasks as unknown as Row[], oldSubs as unknown as Row[], SUB_COLS);
    const depsSame = sameList(next.deps as unknown as Row[], oldDeps as unknown as Row[], DEP_COLS);
    if (sameRow(old, next.task) && subsSame && depsSame) continue;
    const base = changes.bases[id];
    if (base !== undefined && Number(old.synced_at) > base && Number(next.task.updated_at) <= Number(old.updated_at)) {
      conflicts.push({ task: rowsToTask(old, oldSubs, oldDeps), version: Number(old.synced_at) });
      continue;
    }
    accepted.push(u);
    const subIds = new Set(next.subtasks.map((x) => x.id));
    const depIds = new Set(next.deps.map((x) => x.depends_on_id));
    for (const x of oldSubs) if (!subIds.has(x.id)) staleSubtasks.push([id, x.id]);
    for (const x of oldDeps) if (!depIds.has(x.depends_on_id)) staleDeps.push([id, x.depends_on_id]);
    const changed = INDEXED.filter((c) => (old[c] ?? null) !== (next.task[c] ?? null));
    rows.push({ ...next, subtasks: subsSame ? [] : next.subtasks, deps: depsSame ? [] : next.deps, isNew: false, changed });
  }
  const deletes = changes.deletes.filter((id) => prev.has(id));
  const added = accepted.filter((u) => !prev.has(u.id as string)).length;
  const net = added - deletes.length;
  if (!accepted.length && !deletes.length && !changes.state) return { error: null, version: version0, bumped: false, conflicts, gone };

  const statements: D1PreparedStatement[] = [];
  if (added > 0 && Number(sync?.task_count ?? 0) + net > DATA_LIMITS.maxTasks) {
    // The counter is a hint (a concurrent save can skew it); near the limit, count exactly and repair it.
    const total = Number((await d.prepare('SELECT COUNT(*) AS n FROM tasks WHERE user_id = ?').bind(userId).first<{ n: number }>())?.n ?? 0);
    if (total + net > DATA_LIMITS.maxTasks) return { error: `You’ve reached the limit of ${DATA_LIMITS.maxTasks.toLocaleString('en')} tasks. Permanently delete some from Trash first.`, version: version0, bumped: false, conflicts, gone };
    statements.push(d.prepare('UPDATE sync_state SET task_count = ?2 WHERE user_id = ?1').bind(userId, total));
  }
  const diff: Diff = emptyDiff();
  if (hasWorkspace) {
    for (const u of accepted) {
      const { task } = taskToRows(u, t);
      const seriesId = typeof u.seriesId === 'string' && ID.test(u.seriesId) ? u.seriesId : null;
      diffTask(prev.get(u.id as string) as PrevTask | undefined, { ...(task as unknown as PrevTask), seriesId }, t, diff);
    }
    for (const id of deletes) diff.events.push(purgedEvent(id, t));
  }
  const write = writeStatements(d, userId, { state: changes.state, rows, staleSubtasks, staleDeps, deletes }, t, net);
  const history = historyStatements(d, userId, diff, rowsOf<StoredEvent>(recentRes));
  const results = await d.batch([...statements, ...write, ...history]);
  const version = Number(rowsOf<{ version: number }>(results[statements.length])[0]?.version ?? version0 + 1);
  return { error: null, version, bumped: true, conflicts, gone };
}

/** saveChangesDetailed, returning only the error message (or null). */
export async function saveChanges(userId: string, changes: Omit<Changes, 'bases'> & { bases?: Record<string, number> }): Promise<string | null> {
  return (await saveChangesDetailed(userId, { ...changes, bases: changes.bases ?? {} })).error;
}
