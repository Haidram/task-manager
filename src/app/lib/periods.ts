import type { Analytics } from '../../server/analytics';
import { DAY } from './dates';

/* Pure helpers for Home and Insights, kept apart from the fetching hook so they can be unit tested. */

/** Local midnight (ms) of a server day number (days since 1970-01-01 in the user's zone). */
export function dayToMs(day: number): number {
  const u = new Date(day * DAY);
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate()).getTime();
}

/** Change from the previous period, as a ratio; null when there's nothing to compare with. */
export function change(cur: number | null, prev: number | null): number | null {
  if (cur == null || prev == null) return null;
  if (prev === 0) return cur === 0 ? 0 : null;
  return (cur - prev) / prev;
}

export interface Bucket {
  key: string;
  start: number;
  label: string;
  created: number;
  completed: number;
}

/** Group the daily series (from day `from` on) into days, weeks (by the user's week start) or months. */
export function bucketSeries(series: Analytics['series'], from: number, by: 'day' | 'week' | 'month', weekStart: 0 | 1, label: (ms: number) => string): Bucket[] {
  const out: Bucket[] = [];
  for (const s of series) {
    if (s.day < from) continue;
    const ms = dayToMs(s.day);
    const d = new Date(ms);
    let start = ms;
    if (by === 'week') start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() - weekStart + 7) % 7)).getTime();
    else if (by === 'month') start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const last = out[out.length - 1];
    if (last && last.start === start) {
      last.created += s.created;
      last.completed += s.completed;
    } else out.push({ key: String(start), start, label: label(start), created: s.created, completed: s.completed });
  }
  return out;
}
