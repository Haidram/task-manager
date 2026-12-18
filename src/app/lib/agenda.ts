import { MINUTE, formatWeekday, isSameDay, startOfDay } from './dates';
import { DAY_MIN, atMinutes, taskSpan } from './time-grid';
import type { Task } from './types';

export interface AgendaItem {
  task: Task;
  /** Start and end clipped to the day, as the block appears on that day's grid. */
  start: number;
  end: number;
  minutes: number;
}

/** Timed blocks that fall on `day`, in time order. All-day tasks are not blocks. */
export function dayAgenda(tasks: readonly Task[], day: number): AgendaItem[] {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = atMinutes(dayStart, DAY_MIN);
  return tasks
    .flatMap((task) => {
      if (task.allDay) return [];
      const span = taskSpan(task);
      if (!span || span.end <= dayStart || span.start >= dayEnd) return [];
      const start = Math.max(span.start, dayStart);
      const end = Math.min(span.end, dayEnd);
      return [{ task, start, end, minutes: Math.round((end - start) / MINUTE) }];
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

const hoursFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** "3 blocks · 4.5 hours scheduled" */
export function agendaSummary(items: readonly AgendaItem[]): string {
  const hours = items.reduce((sum, i) => sum + i.minutes, 0) / 60;
  return `${items.length} ${items.length === 1 ? 'block' : 'blocks'} · ${hoursFormat.format(hours)} ${hours === 1 ? 'hour' : 'hours'} scheduled`;
}

/** "Today’s agenda", or the weekday name for any other day ("Friday’s agenda"). */
export function agendaTitle(day: number, now = Date.now()): string {
  return `${isSameDay(day, now) ? 'Today' : formatWeekday(day, 'long')}’s agenda`;
}

export const durationLabel = (minutes: number) => `${minutes} min`;

/* ---------------- Phone calendar ---------------- */

/** "45 min", "1 hr", "1 hr 30 min". */
export function durationShort(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} hr ${rest} min` : `${h} hr`;
}

const hourCount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

/** "4 events · 3 hours", "1 event · 45 min", "No events". Total time counts overlapping blocks once. */
export function daySummary(count: number, items: readonly AgendaItem[]): string {
  if (count === 0) return 'No events';
  const label = `${count} ${count === 1 ? 'event' : 'events'}`;
  const busy = mergeIntervals(items).reduce((sum, i) => sum + (i.end - i.start), 0) / MINUTE;
  if (busy === 0) return label;
  if (busy < 60) return `${label} · ${Math.round(busy)} min`;
  const hours = busy / 60;
  return `${label} · ${hourCount.format(hours)} ${hours === 1 ? 'hour' : 'hours'}`;
}

export interface Interval {
  start: number;
  end: number;
}

/** Sorted, non-overlapping union of the intervals. */
export function mergeIntervals(items: readonly Interval[]): Interval[] {
  const sorted = [...items].filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ start: i.start, end: i.end });
  }
  return out;
}

export interface FreeSlotOptions {
  /** Working hours, local wall-clock (default 8 AM – 6 PM, the planner's day). */
  startHour?: number;
  endHour?: number;
  /** Shortest gap worth offering (default 30 minutes). */
  minMinutes?: number;
  now?: number;
}

/**
 * The first gap of at least `minMinutes` between the day's timed blocks, inside working hours and not in the past.
 * All-day tasks are deadlines, not blocks, so they never take time. Returns null when no such gap exists, so the
 * caller never claims availability it can't show.
 */
export function findFreeSlot(items: readonly Interval[], day: number, opts: FreeSlotOptions = {}): Interval | null {
  const { startHour = 8, endHour = 18, minMinutes = 30, now = Date.now() } = opts;
  const dayStart = startOfDay(day).getTime();
  const workStart = atMinutes(dayStart, startHour * 60);
  const workEnd = atMinutes(dayStart, endHour * 60);
  // Never offer time that has already passed; round "now" up to the next quarter hour.
  const quarter = 15 * MINUTE;
  let cursor = Math.max(workStart, Math.ceil(now / quarter) * quarter);
  for (const busy of mergeIntervals(items)) {
    if (busy.end <= cursor) continue;
    if (busy.start >= workEnd) break;
    if (busy.start - cursor >= minMinutes * MINUTE) return { start: cursor, end: Math.min(busy.start, workEnd) };
    cursor = Math.max(cursor, busy.end);
  }
  return workEnd - cursor >= minMinutes * MINUTE ? { start: cursor, end: workEnd } : null;
}
