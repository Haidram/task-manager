import type { Analytics, PeriodSummary } from '../../server/analytics';
import { bucketSeries, dayToMs } from './periods';

/*
 * Pure selectors for the Insights page. Every figure comes from the server aggregates (`/api/analytics`, built from the
 * user's tasks, task events and occurrences); these helpers only derive, word and format them, so they're unit tested.
 */

export type RangeDays = 7 | 30 | 90 | 365;
export type Grain = 'day' | 'week';

export const RANGES: { days: RangeDays; label: string }[] = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
];

/** How the current and previous periods read in a sentence ("New tasks this week", "3 more than last week"). */
export function periodWords(days: number): { current: string; previous: string } {
  if (days === 7) return { current: 'this week', previous: 'last week' };
  if (days === 365) return { current: 'in the last year', previous: 'the year before' };
  return { current: `in the last ${days} days`, previous: `the previous ${days} days` };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** "Dec 11–17, 2026", "Nov 18 – Dec 17, 2026" or "Dec 18, 2025 – Dec 17, 2026". */
export function formatRange(startMs: number, endMs: number, locale = 'en-US'): string {
  const a = new Date(startMs);
  const b = new Date(endMs);
  const md = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const day = new Intl.DateTimeFormat(locale, { day: 'numeric' });
  const year = b.getFullYear();
  if (a.getFullYear() !== year) {
    const full = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric' });
    return `${full.format(a)} – ${full.format(b)}`;
  }
  if (a.getMonth() !== b.getMonth()) return `${md.format(a)} – ${md.format(b)}, ${year}`;
  if (a.getDate() === b.getDate()) return `${md.format(a)}, ${year}`;
  return `${md.format(a)}–${day.format(b)}, ${year}`;
}

/** "3 more than last week", "2 fewer than …", "Same as …". */
export function compareCount(cur: number, prev: number, previousWords: string): string {
  const d = cur - prev;
  if (d === 0) return `Same as ${previousWords}`;
  return `${Math.abs(d).toLocaleString('en-US')} ${d > 0 ? 'more' : 'fewer'} than ${previousWords}`;
}

export interface DeadlineSplit {
  /** Deadlines that passed in the period. */
  passed: number;
  /** Done (at any time). */
  done: number;
  onTime: number;
  late: number;
  overdue: number;
}

/**
 * Split of the deadlines that passed in the period: finished by the deadline, finished after it, still open.
 * The server reports the passed count, how many were missed or late, and the share that is done.
 */
export function deadlineSplit(s: PeriodSummary): DeadlineSplit {
  const passed = s.deadlinesDue;
  const onTime = Math.max(0, passed - s.deadlinesMissed);
  const done = Math.min(passed, Math.max(onTime, Math.round((s.completionRate ?? 0) * passed)));
  return { passed, done, onTime, late: done - onTime, overdue: passed - done };
}

export interface Kpi {
  label: string;
  value: string;
  sub: string;
}

const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');

export function kpis(data: Analytics): Kpi[] {
  const { current: c, previous: p } = data;
  const words = periodWords(data.days);
  const d = deadlineSplit(c);
  return [
    { label: 'Created', value: c.created.toLocaleString('en-US'), sub: `New tasks ${words.current}` },
    { label: 'Completed', value: c.completed.toLocaleString('en-US'), sub: compareCount(c.completed, p.completed, words.previous) },
    {
      label: 'Due tasks completed',
      value: pct(d.done, d.passed),
      sub: d.passed ? `${d.done} of ${plural(d.passed, 'due task')} finished` : 'No deadlines passed yet',
    },
    {
      label: 'On time',
      value: pct(d.onTime, d.passed),
      sub: d.passed ? `${d.onTime} of ${d.passed} finished by deadline` : 'No deadlines passed yet',
    },
  ];
}

/** "3 h 24 min", "45 min", "2 d 5 h"; "—" when nothing was completed. */
export function formatSpan(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const min = Math.round(ms / 60_000);
  if (min < 1) return '< 1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const days = Math.floor(h / 24);
  return h % 24 ? `${days} d ${h % 24} h` : `${days} d`;
}

export interface Habit {
  label: string;
  value: string;
  sub: string;
}

export function habits(data: Analytics): Habit[] {
  const c = data.current;
  return [
    { label: 'Average time to finish', value: formatSpan(c.avgCompletionMs), sub: 'From creation to completion' },
    {
      label: 'Reschedules',
      value: c.reschedules.toLocaleString('en-US'),
      sub: c.reschedules ? `Across ${plural(c.rescheduledTasks, 'task')}` : 'No due dates moved',
    },
    {
      label: 'Completion streak',
      value: plural(data.streak.current, 'day'),
      sub: `Best this year • ${plural(data.streak.longest, 'day')}`,
    },
    {
      label: 'Recurring tasks',
      value: c.recurringDue ? `${c.recurringMet} of ${c.recurringDue}` : '—',
      sub: c.recurringDue ? 'Completed on schedule' : 'No repeating deadlines',
    },
  ];
}

export interface ActivityBar {
  key: string;
  /** Axis label: "Fri 11" for days, "Dec 7" for weeks. */
  label: string;
  /** Full label for the tooltip and the table. */
  title: string;
  created: number;
  completed: number;
}

/** Created and completed per day or per week (by the user's week start) of the current period. */
export function activitySeries(data: Analytics, grain: Grain, weekStart: 0 | 1, locale = 'en-US'): ActivityBar[] {
  const wd = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  const md = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const long = new Intl.DateTimeFormat(locale, { weekday: 'long', month: 'short', day: 'numeric' });
  return bucketSeries(data.series, data.start, grain, weekStart, () => '').map((b) => {
    const d = new Date(b.start);
    return {
      key: b.key,
      label: grain === 'day' ? `${wd.format(d)} ${d.getDate()}` : md.format(d),
      title: grain === 'day' ? long.format(d) : `Week of ${md.format(d)}`,
      created: b.created,
      completed: b.completed,
    };
  });
}

/** Integer y-axis ticks from 0 with a 1/2/5 × 10ⁿ step and at most `count` intervals. */
export function yTicks(max: number, count = 4): number[] {
  const m = Math.max(1, Math.ceil(max));
  const raw = Math.max(1, m / count);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((f) => f * pow).find((s) => s >= raw) ?? raw;
  const top = Math.ceil(m / step) * step;
  return Array.from({ length: top / step + 1 }, (_, i) => i * step);
}

/** Show every nth x-axis label so at most `max` labels appear. */
export const labelEvery = (n: number, max = 8) => Math.max(1, Math.ceil(n / max));

/** Local midnights of the first and last day of the current period. */
export const periodBounds = (data: Analytics) => ({ start: dayToMs(data.start), end: dayToMs(data.today) });

/** Nothing to show: no task created, completed or due in either period, and no streak history. */
export function isEmptyInsights(data: Analytics): boolean {
  const quiet = (s: PeriodSummary) => !s.created && !s.completed && !s.deadlinesDue && !s.reschedules && !s.recurringDue;
  return quiet(data.current) && quiet(data.previous) && data.series.every((s) => !s.created && !s.completed) && data.streak.longest === 0 && data.recurring.length === 0;
}
