/**
 * Home and Insights aggregates, computed in D1 from the existing tables:
 *
 * - `tasks` for the current state: when a task was created, finally completed (a reopened task is not `done`, and
 *   completing it again moves `completed_at`), its deadline, category and priority;
 * - `task_events` for what state alone can't tell: reschedules and reopens;
 * - `task_occurrences` for recurring/perpetual completions.
 *
 * Every query is a range scan on a `(user_id, time)` index (migration 0006, or the primary key of `task_events`),
 * grouped in SQL, so a request reads only the rows of the requested period and returns a few hundred small rows.
 * All six statements run in one batch.
 *
 * Time zones: days are the user's local calendar days. SQLite has no time zone support, so the server computes the
 * UTC offsets in force over the period (with DST changes) and turns them into a CASE expression; a local day is
 * then `floor((utc + offset) / DAY)`, numbered from 1970-01-01.
 */

export const DAY_MS = 86_400_000;
export const STREAK_WINDOW_DAYS = 365;
export const MAX_ANALYTICS_DAYS = 365;

/* ---------------- Time zones ---------------- */

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** Offset of `tz` from UTC at `ms`, in ms (positive east of Greenwich). */
export function tzOffset(tz: string, ms: number): number {
  const p: Record<string, number> = {};
  for (const part of formatter(tz).formatToParts(ms)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  const asUtc = Date.UTC(p.year ?? 1970, (p.month ?? 1) - 1, p.day ?? 1, (p.hour ?? 0) % 24, p.minute ?? 0, p.second ?? 0);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** [start, offset] pairs, ascending. The first applies to everything before the second. */
export type Segments = [number, number][];

/** Offsets in force between `from` and `to`, with the exact instant of each change. */
export function tzSegments(tz: string, from: number, to: number): Segments {
  const segs: Segments = [[Number.MIN_SAFE_INTEGER, tzOffset(tz, from)]];
  let prevT = from;
  let prevO = segs[0]?.[1] ?? 0;
  // Offsets never change twice within 12 hours, so sampling at that step finds every change.
  for (let t = from; t < to + 12 * 3600_000; t += 12 * 3600_000) {
    const o = tzOffset(tz, t);
    if (o !== prevO) {
      let lo = prevT;
      let hi = t;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (tzOffset(tz, mid) === prevO) lo = mid;
        else hi = mid;
      }
      segs.push([hi, o]);
      prevO = o;
    }
    prevT = t;
  }
  return segs;
}

function offsetAt(ms: number, segs: Segments): number {
  let o = segs[0]?.[1] ?? 0;
  for (const [s, off] of segs) if (ms >= s) o = off;
  return o;
}

/** Local day number (days since 1970-01-01 in the user's zone). */
export const localDay = (ms: number, segs: Segments) => Math.floor((ms + offsetAt(ms, segs)) / DAY_MS);

/** UTC instant of local midnight starting `day`. */
export function dayStart(day: number, segs: Segments): number {
  const guess = day * DAY_MS - offsetAt(day * DAY_MS, segs);
  return day * DAY_MS - offsetAt(guess, segs);
}

/** SQL for the local day of an integer ms column, using offsets computed above (integers only, never user input). */
export function localDaySql(col: string, segs: Segments): string {
  for (const [s, o] of segs) if (!Number.isSafeInteger(s) || !Number.isSafeInteger(o)) throw new Error('Invalid offset table.');
  const [first, ...rest] = segs;
  const offset = rest.length
    ? `CASE ${rest.map(([s], i) => `WHEN ${col} < ${s} THEN ${i === 0 ? first?.[1] : rest[i - 1]?.[1]}`).join(' ')} ELSE ${rest[rest.length - 1]?.[1]} END`
    : String(first?.[1] ?? 0);
  return `((CAST(${col} AS INTEGER) + ${offset}) / ${DAY_MS})`;
}

/* ---------------- Queries ---------------- */

interface CompletionRow {
  day: number;
  cat: string | null;
  priority: string;
  n: number;
  with_due: number;
  on_time: number;
  cycle_ms: number;
  cycle_n: number;
}
interface DayCount {
  day: number;
  n: number;
}
interface DeadlineRow {
  cur: number;
  rec: number;
  due: number;
  done: number;
  met: number;
}
interface EventRow {
  cur: number;
  type: 'rescheduled' | 'reopened';
  n: number;
  tasks: number;
  later: number;
}
interface TopRescheduledRow {
  task_id: string;
  n: number;
  later: number;
}
interface OccurrenceRow {
  series: string;
  cur: number;
  n: number;
  days: number;
  on_schedule: number;
}

/*
 * Optional filters, bound as ?6 category ('' = uncategorised), ?7 priority, ?8 assignee; NULL means any. They're plain
 * predicates on rows the range scan already reads, so an unfiltered request reads exactly what it did before.
 * Statements that don't use ?4/?5 bind NULL there to keep the numbering.
 */
const TASK_FILTER = `(?6 IS NULL OR COALESCE(category_id, '') = ?6) AND (?7 IS NULL OR priority = ?7) AND (?8 IS NULL OR assignee_id = ?8)`;
/** For history tables: only when a filter is set, the matching task ids (one primary-key range read of the user's tasks). */
const EVENT_FILTER = `(?6 IS NULL AND ?7 IS NULL AND ?8 IS NULL OR task_id IN (SELECT id FROM tasks WHERE user_id = ?1 AND ${TASK_FILTER}))`;

export function analyticsSql(segs: Segments) {
  const ld = (c: string) => localDaySql(c, segs);
  // All-day deadlines last until the end of their local day.
  const onTime = `CASE WHEN all_day = 1 THEN ${ld('completed_at')} <= ${ld('due_at')} ELSE completed_at <= due_at END`;
  const later = `(from_value IS NOT NULL AND to_value IS NOT NULL AND to_value > from_value)`;
  return {
    /** ?1 user, ?2 from, ?3 until. Final completions (status still done) per local day × category × priority. */
    completions: `SELECT ${ld('completed_at')} AS day, category_id AS cat, priority, COUNT(*) AS n,
      SUM(due_at IS NOT NULL) AS with_due,
      SUM(due_at IS NOT NULL AND ${onTime}) AS on_time,
      SUM(CASE WHEN completed_at > created_at THEN completed_at - created_at ELSE 0 END) AS cycle_ms,
      SUM(completed_at > created_at) AS cycle_n
      FROM tasks WHERE user_id = ?1 AND completed_at >= ?2 AND completed_at < ?3 AND status = 'done' AND type = 'one_time' AND deleted_at IS NULL
        AND ${TASK_FILTER}
      GROUP BY day, cat, priority`,
    /** ?1 user, ?2 from, ?3 until. */
    created: `SELECT ${ld('created_at')} AS day, COUNT(*) AS n FROM tasks
      WHERE user_id = ?1 AND created_at >= ?2 AND created_at < ?3 AND deleted_at IS NULL AND ${TASK_FILTER} GROUP BY day`,
    /** ?1 user, ?2 from, ?3 now (or the period end, if earlier), ?4 current-period start, ?5 today. Deadlines that have passed, met or missed. */
    deadlines: `SELECT (due_at >= ?4) AS cur, (recurrence_freq IS NOT NULL) AS rec, COUNT(*) AS due,
      SUM(status = 'done') AS done,
      SUM(status = 'done' AND completed_at IS NOT NULL AND ${onTime}) AS met
      FROM tasks WHERE user_id = ?1 AND due_at >= ?2 AND due_at < ?3 AND type = 'one_time' AND deleted_at IS NULL
        AND (all_day = 0 OR ${ld('due_at')} < ?5) AND ${TASK_FILTER}
      GROUP BY cur, rec`,
    /** ?1 user, ?2 from, ?3 until, ?4 current-period start. */
    events: `SELECT (at >= ?4) AS cur, type, COUNT(*) AS n, COUNT(DISTINCT task_id) AS tasks,
      SUM(type = 'rescheduled' AND ${later}) AS later
      FROM task_events WHERE user_id = ?1 AND at >= ?2 AND at < ?3 AND type IN ('rescheduled', 'reopened') AND ${EVENT_FILTER} GROUP BY cur, type`,
    /**
     * ?1 user, ?3 until, ?4 current-period start. The tasks whose due date moved most often in the current period,
     * with how many of those moves were later (postponed). Moves recorded without both dates count only as changes.
     */
    topRescheduled: `SELECT task_id, COUNT(*) AS n, SUM(${later}) AS later
      FROM task_events WHERE user_id = ?1 AND at >= ?4 AND at < ?3 AND type = 'rescheduled' AND ${EVENT_FILTER}
      GROUP BY task_id ORDER BY n DESC, MAX(at) DESC LIMIT 8`,
    /**
     * ?1 user, ?2 from, ?3 until. Days with any completion: done one-time tasks (recurring instances included) and
     * repeating/perpetual occurrences, ignoring tasks in Trash. Home's localMomentum() applies the same rule to the
     * synced copy, so both show the same streak. One difference remains by design: occurrences of tasks that were
     * permanently deleted still count here (history is kept 400 days), while the browser no longer has those tasks.
     */
    activeDays: `SELECT ${ld('completed_at')} AS day FROM tasks
        WHERE user_id = ?1 AND completed_at >= ?2 AND completed_at < ?3 AND status = 'done' AND type = 'one_time' AND deleted_at IS NULL
      UNION SELECT ${ld('o.completed_at')} FROM task_occurrences o
        WHERE o.user_id = ?1 AND o.completed_at >= ?2 AND o.completed_at < ?3
          AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.user_id = o.user_id AND t.id = o.task_id AND t.deleted_at IS NOT NULL)`,
    /** ?1 user, ?2 from, ?3 until, ?4 current-period start. */
    occurrences: `SELECT series_id AS series, (completed_at >= ?4) AS cur, COUNT(*) AS n, COUNT(DISTINCT ${ld('completed_at')}) AS days,
      SUM(due_at IS NULL OR ${ld('completed_at')} <= ${ld('due_at')}) AS on_schedule
      FROM task_occurrences WHERE user_id = ?1 AND completed_at >= ?2 AND completed_at < ?3 AND ${EVENT_FILTER} GROUP BY series, cur`,
  };
}

/* ---------------- Result ---------------- */

export interface PeriodSummary {
  created: number;
  completed: number;
  /** Completed per day. */
  perDay: number;
  /** Tasks whose deadline passed in the period that are done (at any time). */
  completionRate: number | null;
  /** Tasks whose deadline passed in the period that were done by the deadline. */
  adherence: number | null;
  /** Completed tasks with a deadline that were done by it. */
  onTimeRate: number | null;
  avgCompletionMs: number | null;
  deadlinesDue: number;
  deadlinesMissed: number;
  reschedules: number;
  rescheduledTasks: number;
  /** Reschedules that moved the deadline later. */
  postponed: number;
  reopened: number;
  recurringDue: number;
  recurringMet: number;
  /** Recurring instances due in the period that were completed on schedule. */
  consistency: number | null;
  activeDays: number;
}

export interface Breakdown {
  key: string | null;
  completed: number;
  withDue: number;
  onTime: number;
  avgCompletionMs: number | null;
  previous: number;
}

export interface Analytics {
  tz: string;
  days: number;
  /** Local day numbers. */
  today: number;
  start: number;
  /** One entry per local day from the previous period's start to today (2 × days entries). */
  series: { day: number; created: number; completed: number }[];
  current: PeriodSummary;
  previous: PeriodSummary;
  byCategory: Breakdown[];
  byPriority: Breakdown[];
  /** Completions in the current period by weekday, 0 = Sunday. */
  weekdays: number[];
  topDays: { day: number; completed: number }[];
  streak: { current: number; longest: number; activeToday: boolean };
  recurring: { seriesId: string; completed: number; onSchedule: number; activeDays: number; previous: number }[];
  /** Least-squares slope of daily completions in the current period, per week. */
  trendPerWeek: number;
  /** Tasks whose due date moved most often in the current period (from the change history; never estimated). */
  rescheduledTop: { taskId: string; changes: number; postponed: number }[];
}

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

/** Weekday (0 = Sunday) of a local day number; day 0 was a Thursday. */
export const weekdayOf = (day: number) => (((day + 4) % 7) + 7) % 7;

export function streaks(days: Iterable<number>, today: number) {
  const set = new Set(days);
  // Today still counts as "in progress": a streak only breaks once a whole day passes with nothing done.
  let d = set.has(today) ? today : today - 1;
  let current = 0;
  while (set.has(d)) {
    current++;
    d--;
  }
  let longest = 0;
  let run = 0;
  let prev = Number.NaN;
  for (const x of [...set].sort((a, b) => a - b)) {
    run = x === prev + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = x;
  }
  return { current, longest, activeToday: set.has(today) };
}

export function slope(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  values.forEach((y, x) => {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  });
  return den ? num / den : 0;
}

export interface AnalyticsFilter {
  /** Category id, or '' for uncategorised. */
  category?: string | null;
  priority?: string | null;
  assignee?: string | null;
}

export interface AnalyticsQuery {
  tz: string;
  days: number;
  now: number;
  /** Last local day of the period (days since 1970-01-01). Defaults to today; never later than today. */
  end?: number;
  filter?: AnalyticsFilter;
}

/** Local day number of a `YYYY-MM-DD` calendar date, or null when malformed. */
export function dayOfKey(key: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return ms / DAY_MS;
}

export async function readAnalytics(d: D1Database, userId: string, q: AnalyticsQuery): Promise<Analytics & { version: number }> {
  const { tz, days, now } = q;
  const realToday = localDay(now, tzSegments(tz, now - DAY_MS, now + DAY_MS));
  const end = Math.min(q.end ?? realToday, realToday);
  const back = Math.max(realToday - end + 2 * days, STREAK_WINDOW_DAYS) + 2;
  const segs = tzSegments(tz, now - back * DAY_MS, now + 2 * DAY_MS);
  const today = localDay(now, segs);
  const start = end - days + 1;
  const from = dayStart(start - days, segs);
  const curFrom = dayStart(start, segs);
  const until = dayStart(end + 1, segs);
  const streakFrom = dayStart(today - STREAK_WINDOW_DAYS + 1, segs);
  const sql = analyticsSql(segs);
  const f = q.filter ?? {};
  const filters = [f.category ?? null, f.priority ?? null, f.assignee ?? null] as const;

  const [completions, created, deadlines, events, active, occurrences, top, sync] = await d.batch([
    d.prepare(sql.completions).bind(userId, from, until, null, null, ...filters),
    d.prepare(sql.created).bind(userId, from, until, null, null, ...filters),
    d.prepare(sql.deadlines).bind(userId, from, Math.min(now, until), curFrom, today, ...filters),
    d.prepare(sql.events).bind(userId, from, until, curFrom, null, ...filters),
    d.prepare(sql.activeDays).bind(userId, streakFrom, dayStart(today + 1, segs)),
    d.prepare(sql.occurrences).bind(userId, from, until, curFrom, null, ...filters),
    d.prepare(sql.topRescheduled).bind(userId, null, until, curFrom, null, ...filters),
    // The sync version these figures reflect, so the client can reuse them until something changes.
    d.prepare('SELECT version FROM sync_state WHERE user_id = ?').bind(userId),
  ]);
  const rows = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];
  const built = buildAnalytics({
    tz,
    days,
    today: end,
    streakToday: today,
    topRescheduled: rows<TopRescheduledRow>(top),
    completions: rows<CompletionRow>(completions),
    created: rows<DayCount>(created),
    deadlines: rows<DeadlineRow>(deadlines),
    events: rows<EventRow>(events),
    activeDays: rows<{ day: number }>(active).map((r) => Number(r.day)),
    occurrences: rows<OccurrenceRow>(occurrences),
  });
  return { ...built, version: Number(rows<{ version: number }>(sync)[0]?.version ?? 0) };
}

type Totals = { completed: number; withDue: number; onTime: number; cycleMs: number; cycleN: number };
const totals = (): Totals => ({ completed: 0, withDue: 0, onTime: 0, cycleMs: 0, cycleN: 0 });

/** Roll the grouped rows up into the response. Separate from the queries so it can be tested directly. */
export function buildAnalytics(r: {
  tz: string;
  days: number;
  today: number;
  completions: CompletionRow[];
  created: DayCount[];
  deadlines: DeadlineRow[];
  events: EventRow[];
  activeDays: number[];
  occurrences: OccurrenceRow[];
  /** The real today, when the period ends earlier (custom ranges); streaks always run to today. */
  streakToday?: number;
  topRescheduled?: TopRescheduledRow[];
}): Analytics {
  const { days, today } = r;
  const start = today - days + 1;
  const prevStart = start - days;
  const N = (v: unknown) => Number(v ?? 0);

  const series = Array.from({ length: 2 * days }, (_, i) => ({ day: prevStart + i, created: 0, completed: 0 }));
  const at = (day: number) => series[day - prevStart];
  for (const c of r.created) {
    const s = at(N(c.day));
    if (s) s.created += N(c.n);
  }

  const period: [Totals, Totals] = [totals(), totals()]; // [previous, current]
  const byCat = new Map<string | null, Totals & { previous: number }>();
  const byPri = new Map<string | null, Totals & { previous: number }>();
  const weekdays = Array.from({ length: 7 }, () => 0);
  for (const c of r.completions) {
    const day = N(c.day);
    const s = at(day);
    if (!s) continue;
    const n = N(c.n);
    s.completed += n;
    const cur = day >= start;
    const add = (t: Totals) => {
      t.completed += n;
      t.withDue += N(c.with_due);
      t.onTime += N(c.on_time);
      t.cycleMs += N(c.cycle_ms);
      t.cycleN += N(c.cycle_n);
    };
    add(period[cur ? 1 : 0]);
    for (const [map, key] of [
      [byCat, c.cat ?? null],
      [byPri, c.priority],
    ] as const) {
      let g = map.get(key);
      if (!g) {
        g = { ...totals(), previous: 0 };
        map.set(key, g);
      }
      if (cur) add(g);
      else g.previous += n;
    }
    if (cur) weekdays[weekdayOf(day)] = (weekdays[weekdayOf(day)] ?? 0) + n;
  }

  const summary = (cur: 0 | 1): PeriodSummary => {
    const t = period[cur];
    const dl = r.deadlines.filter((x) => N(x.cur) === cur);
    const sum = (rows: DeadlineRow[], k: 'due' | 'done' | 'met') => rows.reduce((a, x) => a + N(x[k]), 0);
    const due = sum(dl, 'due');
    const met = sum(dl, 'met');
    const rec = dl.filter((x) => N(x.rec) === 1);
    const ev = (type: EventRow['type']) => r.events.find((x) => N(x.cur) === cur && x.type === type);
    const lo = cur ? start : prevStart;
    const hi = cur ? today : start - 1;
    return {
      created: series.filter((s) => s.day >= lo && s.day <= hi).reduce((a, s) => a + s.created, 0),
      completed: t.completed,
      perDay: t.completed / days,
      completionRate: ratio(sum(dl, 'done'), due),
      adherence: ratio(met, due),
      onTimeRate: ratio(t.onTime, t.withDue),
      avgCompletionMs: t.cycleN ? t.cycleMs / t.cycleN : null,
      deadlinesDue: due,
      deadlinesMissed: due - met,
      reschedules: N(ev('rescheduled')?.n),
      rescheduledTasks: N(ev('rescheduled')?.tasks),
      postponed: N(ev('rescheduled')?.later),
      reopened: N(ev('reopened')?.n),
      recurringDue: sum(rec, 'due'),
      recurringMet: sum(rec, 'met'),
      consistency: ratio(sum(rec, 'met'), sum(rec, 'due')),
      activeDays: r.activeDays.filter((d) => d >= lo && d <= hi).length,
    };
  };

  const breakdown = (map: typeof byCat): Breakdown[] =>
    [...map.entries()]
      .map(([key, g]) => ({ key, completed: g.completed, withDue: g.withDue, onTime: g.onTime, avgCompletionMs: g.cycleN ? g.cycleMs / g.cycleN : null, previous: g.previous }))
      .sort((a, b) => b.completed - a.completed || b.previous - a.previous);

  const recurring = new Map<string, Analytics['recurring'][number]>();
  for (const o of r.occurrences) {
    let x = recurring.get(o.series);
    if (!x) {
      x = { seriesId: o.series, completed: 0, onSchedule: 0, activeDays: 0, previous: 0 };
      recurring.set(o.series, x);
    }
    if (N(o.cur)) {
      x.completed += N(o.n);
      x.onSchedule += N(o.on_schedule);
      x.activeDays += N(o.days);
    } else x.previous += N(o.n);
  }

  const current = series.filter((s) => s.day >= start);
  return {
    tz: r.tz,
    days,
    today,
    start,
    series,
    current: summary(1),
    previous: summary(0),
    byCategory: breakdown(byCat),
    byPriority: breakdown(byPri),
    weekdays,
    topDays: current
      .filter((s) => s.completed > 0)
      .sort((a, b) => b.completed - a.completed || b.day - a.day)
      .slice(0, 3)
      .map(({ day, completed }) => ({ day, completed })),
    streak: streaks(r.activeDays, r.streakToday ?? today),
    recurring: [...recurring.values()].sort((a, b) => b.completed - a.completed || b.previous - a.previous),
    trendPerWeek: slope(current.map((s) => s.completed)) * 7,
    rescheduledTop: (r.topRescheduled ?? []).map((x) => ({ taskId: String(x.task_id), changes: N(x.n), postponed: N(x.later) })),
  };
}
