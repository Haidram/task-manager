/**
 * Task history and recurring-task occurrences.
 *
 * Events are derived on the server while saving, by comparing the stored task row with the incoming one, so the
 * client needs no changes. Only meaningful changes are kept (status, completion, dates, priority, trash, perpetual
 * logs), each as one small row with a from/to value: no task snapshots.
 *
 * Undo: the client undoes by restoring an earlier state, which syncs as the reverse change. A new event that exactly
 * reverses an event recorded for the same task in the last UNDO_WINDOW_MS deletes that event instead of being stored,
 * so undone actions leave no trace in analytics.
 */

export const UNDO_WINDOW_MS = 5 * 60 * 1000;
export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type EventType =
  | 'created'
  | 'completed'
  | 'reopened'
  | 'status'
  | 'rescheduled'
  | 'start_moved'
  | 'planned'
  | 'priority'
  | 'trashed'
  | 'restored'
  | 'purged'
  | 'logged'
  | 'unlogged';

const INVERSE: Record<EventType, EventType> = {
  created: 'purged',
  purged: 'created',
  completed: 'reopened',
  reopened: 'completed',
  trashed: 'restored',
  restored: 'trashed',
  logged: 'unlogged',
  unlogged: 'logged',
  status: 'status',
  rescheduled: 'rescheduled',
  start_moved: 'start_moved',
  planned: 'planned',
  priority: 'priority',
};

type Value = string | number | null;

export interface TaskEvent {
  task_id: string;
  type: EventType;
  inv: EventType;
  at: number;
  from: Value;
  to: Value;
}

export interface Occurrence {
  series_id: string;
  occurrence_at: number;
  task_id: string;
  due_at: number | null;
  completed_at: number;
}

/** The stored columns history needs. */
export interface PrevTask {
  id: string;
  status: string;
  type: string;
  due_at: number | null;
  start_at: number | null;
  planned_for: string | null;
  priority: string;
  deleted_at: number | null;
  completed_at: number | null;
  completions: string;
  recurrence_freq: string | null;
}

export const PREV_COLUMNS = 'id, status, type, due_at, start_at, planned_for, priority, deleted_at, completed_at, completions, recurrence_freq';

/** The incoming row (already normalised by userdata.ts) plus the series id the client sent, if any. */
export type NextTask = Omit<PrevTask, 'completions'> & { completions: string; seriesId: string | null };

const parseList = (s: string): number[] => {
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
  } catch {
    return [];
  }
};

export interface Diff {
  events: TaskEvent[];
  occurrences: Occurrence[];
  /** Occurrences to remove (series_id, occurrence_at). */
  removed: { series_id: string; occurrence_at: number }[];
}

export function emptyDiff(): Diff {
  return { events: [], occurrences: [], removed: [] };
}

/** Add the events and occurrence changes for one task write (prev undefined = new task) to `out`. */
export function diffTask(prev: PrevTask | undefined, next: NextTask, t: number, out: Diff): void {
  const ev = (type: EventType, from: Value, to: Value, at = t) => out.events.push({ task_id: next.id, type, inv: INVERSE[type], at, from, to });
  if (!prev) {
    ev('created', null, null);
    return;
  }
  const series = next.seriesId ?? next.id;
  const repeats = !!(next.recurrence_freq ?? prev.recurrence_freq);

  const wasDone = prev.status === 'done';
  const isDone = next.status === 'done';
  if (!wasDone && isDone) {
    const at = next.completed_at ?? t;
    ev('completed', prev.status, 'done', at);
    if (repeats && next.type === 'one_time') out.occurrences.push({ series_id: series, occurrence_at: next.due_at ?? at, task_id: next.id, due_at: next.due_at, completed_at: at });
  } else if (wasDone && !isDone) {
    ev('reopened', 'done', next.status);
    const key = next.due_at ?? prev.completed_at;
    if (repeats && next.type === 'one_time' && key != null) out.removed.push({ series_id: series, occurrence_at: key });
  } else if (prev.status !== next.status) {
    ev('status', prev.status, next.status);
  }

  // Perpetual tasks log completions; the client advances their due date itself, which is not a reschedule.
  const before = new Set(parseList(prev.completions));
  const after = parseList(next.completions);
  const afterSet = new Set(after);
  const logged = after.filter((c) => !before.has(c));
  logged.forEach((c, i) => {
    ev('logged', null, c, c);
    out.occurrences.push({ series_id: next.id, occurrence_at: c, task_id: next.id, due_at: i === 0 ? prev.due_at : null, completed_at: c });
  });
  // The client keeps the newest 365 entries; older ones falling off the end are not "unlogged".
  const oldestKept = after.length ? Math.min(...after) : Number.NEGATIVE_INFINITY;
  for (const c of before) {
    if (afterSet.has(c) || c < oldestKept) continue;
    ev('unlogged', c, null);
    out.removed.push({ series_id: next.id, occurrence_at: c });
  }

  if (!logged.length) {
    if (prev.due_at !== next.due_at) ev('rescheduled', prev.due_at, next.due_at);
    else if (prev.start_at !== next.start_at) ev('start_moved', prev.start_at, next.start_at);
  }
  if (prev.planned_for !== next.planned_for) ev('planned', prev.planned_for, next.planned_for);
  if (prev.priority !== next.priority) ev('priority', prev.priority, next.priority);
  if (prev.deleted_at == null && next.deleted_at != null) ev('trashed', null, next.deleted_at);
  else if (prev.deleted_at != null && next.deleted_at == null) ev('restored', prev.deleted_at, null);
}

export function purgedEvent(taskId: string, t: number): TaskEvent {
  return { task_id: taskId, type: 'purged', inv: 'created', at: t, from: null, to: null };
}

/* ---------------- SQL ---------------- */

const j = (path: string) => `json_extract(j.value, '$.${path}')`;
const REVERSES = `task_events.task_id = ${j('task_id')} AND task_events.type = ${j('inv')} AND task_events.from_value IS ${j('to')} AND task_events.to_value IS ${j('from')}`;

export const HISTORY_SQL = {
  /** ?1 user, ?2 events JSON, ?3 undo-window start. Skips events that reverse a recent one. */
  insertEvents: `INSERT INTO task_events (user_id, at, task_id, type, from_value, to_value)
    SELECT ?1, ${j('at')}, ${j('task_id')}, ${j('type')}, ${j('from')}, ${j('to')} FROM json_each(?2) j
    WHERE NOT EXISTS (SELECT 1 FROM task_events WHERE task_events.user_id = ?1 AND task_events.at >= ?3 AND ${REVERSES})
    ON CONFLICT DO NOTHING`,
  /** Then removes the recent events those reversals cancelled. Must run after insertEvents. */
  cancelReversed: `DELETE FROM task_events WHERE user_id = ?1 AND at >= ?3
    AND EXISTS (SELECT 1 FROM json_each(?2) j WHERE ${REVERSES})`,
  upsertOccurrences: `INSERT INTO task_occurrences (user_id, series_id, occurrence_at, task_id, due_at, completed_at)
    SELECT ?1, ${j('series_id')}, ${j('occurrence_at')}, ${j('task_id')}, ${j('due_at')}, ${j('completed_at')} FROM json_each(?2) j WHERE true
    ON CONFLICT (user_id, series_id, occurrence_at) DO UPDATE SET task_id = excluded.task_id, due_at = excluded.due_at, completed_at = excluded.completed_at`,
  deleteOccurrences: `DELETE FROM task_occurrences WHERE user_id = ?1
    AND EXISTS (SELECT 1 FROM json_each(?2) j WHERE task_occurrences.series_id = ${j('series_id')} AND task_occurrences.occurrence_at = ${j('occurrence_at')})`,
};

/** Statements that record a diff; append them to the same batch as the task writes. */
export function historyStatements(d: D1Database, userId: string, diff: Diff, t: number): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  if (diff.events.length) {
    const events = JSON.stringify(diff.events);
    out.push(d.prepare(HISTORY_SQL.insertEvents).bind(userId, events, t - UNDO_WINDOW_MS), d.prepare(HISTORY_SQL.cancelReversed).bind(userId, events, t - UNDO_WINDOW_MS));
  }
  // Removals first, so completing → reopening → completing again in one sync ends with the occurrence present.
  if (diff.removed.length) out.push(d.prepare(HISTORY_SQL.deleteOccurrences).bind(userId, JSON.stringify(diff.removed)));
  if (diff.occurrences.length) out.push(d.prepare(HISTORY_SQL.upsertOccurrences).bind(userId, JSON.stringify(diff.occurrences)));
  return out;
}

/* ---------------- Scheduled maintenance ---------------- */

const PURGE_CHUNK = 500;
const PURGE_ROUNDS = 10;

/**
 * Permanently delete tasks that have been in the trash for 30 days, for every user, with their subtasks,
 * dependencies (in both directions) and a 'purged' history event. Runs from the daily Cron Trigger.
 * Each round is one read and one batch, so a run stays far below the per-invocation query limit.
 */
export async function purgeTrash(d: D1Database, t = Date.now()): Promise<number> {
  const cutoff = t - TRASH_RETENTION_MS;
  let total = 0;
  for (let round = 0; round < PURGE_ROUNDS; round++) {
    const rows = await d
      .prepare('SELECT user_id, id FROM tasks WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT ?')
      .bind(cutoff, PURGE_CHUNK)
      .all<{ user_id: string; id: string }>();
    if (!rows.results.length) break;
    const keys = JSON.stringify(rows.results.map((r) => [r.user_id, r.id]));
    const pick = `SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1)`;
    await d.batch([
      d.prepare(`INSERT INTO task_events (user_id, at, task_id, type) SELECT json_extract(value, '$[0]'), ?2, json_extract(value, '$[1]'), 'purged' FROM json_each(?1) WHERE true ON CONFLICT DO NOTHING`).bind(keys, t),
      d.prepare(`DELETE FROM task_dependencies WHERE (user_id, depends_on_id) IN (${pick})`).bind(keys),
      d.prepare(`DELETE FROM tasks WHERE (user_id, id) IN (${pick})`).bind(keys),
    ]);
    total += rows.results.length;
    if (rows.results.length < PURGE_CHUNK) break;
  }
  return total;
}

/* ---------------- Reading history ---------------- */

export interface HistoryQuery {
  since: number;
  until: number;
  taskId?: string;
  limit: number;
}

export async function readHistory(d: D1Database, userId: string, q: HistoryQuery) {
  const taskFilter = q.taskId ? ' AND task_id = ?4' : '';
  const params = q.taskId ? [userId, q.since, q.until, q.taskId] : [userId, q.since, q.until];
  const [events, occurrences] = await d.batch([
    d
      .prepare(`SELECT at, task_id AS taskId, type, from_value AS "from", to_value AS "to" FROM task_events WHERE user_id = ?1 AND at >= ?2 AND at < ?3${taskFilter} ORDER BY at DESC LIMIT ${q.limit}`)
      .bind(...params),
    d
      .prepare(
        `SELECT series_id AS seriesId, occurrence_at AS occurrenceAt, task_id AS taskId, due_at AS dueAt, completed_at AS completedAt FROM task_occurrences
         WHERE user_id = ?1 AND completed_at >= ?2 AND completed_at < ?3${taskFilter} ORDER BY completed_at DESC LIMIT ${q.limit}`,
      )
      .bind(...params),
  ]);
  return { events: events?.results ?? [], occurrences: occurrences?.results ?? [] };
}
