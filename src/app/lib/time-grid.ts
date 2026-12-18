import { MINUTE, startOfDay } from './dates';
import type { Task } from './types';

/** Height of one hour row in the time grid. 15 minutes = 11.25px. */
export const HOUR_PX = 45;
export const SNAP_MIN = 15;
export const DAY_MIN = 24 * 60;
/** Working hours shown when the grid opens (8 AM … 5 PM). */
export const WORK_START_HOUR = 8;
/** Blocks with no end get this length. */
export const DEFAULT_BLOCK_MIN = 30;
export const MIN_BLOCK_MIN = 15;

export const minutesToPx = (min: number) => (min / 60) * HOUR_PX;
export const pxToMinutes = (y: number) => (y / HOUR_PX) * 60;

/** Snap minutes to the 15-minute grid. `mode` picks the rounding. */
export function snapMinutes(min: number, mode: 'round' | 'floor' | 'ceil' = 'round', step = SNAP_MIN): number {
  return Math[mode](min / step) * step;
}

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Minutes since local midnight of `day`. Uses wall-clock time so DST days stay aligned to the hour lines. */
export function minutesInDay(t: number, day: number): number {
  const dayStart = startOfDay(day).getTime();
  if (t <= dayStart) return 0;
  const d = new Date(t);
  if (startOfDay(t).getTime() !== dayStart) return DAY_MIN;
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

/** The timestamp `min` minutes after local midnight of `day` (wall-clock, DST-safe). */
export function atMinutes(day: number, min: number): number {
  const d = startOfDay(day);
  d.setMinutes(Math.round(min));
  return d.getTime();
}

export interface Span {
  start: number;
  end: number;
}

/** The time a task occupies: start (or due) to due, or its estimate, or the default length. */
export function taskSpan(t: Pick<Task, 'startAt' | 'dueAt' | 'estimateMin'>): Span | null {
  const start = t.startAt ?? t.dueAt;
  if (start == null) return null;
  const end = t.startAt != null && t.dueAt != null && t.dueAt > t.startAt ? t.dueAt : start + (t.estimateMin ?? DEFAULT_BLOCK_MIN) * MINUTE;
  return { start, end: Math.max(end, start + MIN_BLOCK_MIN * MINUTE) };
}

export interface Placed<T> {
  item: T;
  start: number;
  end: number;
  /** Lane index within its overlap cluster. */
  lane: number;
  /** Lanes in its overlap cluster; the block is 1/lanes of the column wide. */
  lanes: number;
}

/**
 * Lay out overlapping events side by side. Events that overlap (directly or through a chain)
 * form a cluster; each gets the first free lane, and every event in the cluster shares its lane count.
 * Events that don't overlap anything keep the full width.
 */
export function layoutOverlaps<T>(items: readonly (Span & { item: T })[]): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Placed<T>[] = [];
  let cluster: Placed<T>[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    for (const p of cluster) p.lanes = laneEnds.length;
    out.push(...cluster);
    cluster = [];
    laneEnds = [];
  };
  for (const it of sorted) {
    if (it.start >= clusterEnd) flush();
    let lane = laneEnds.findIndex((end) => end <= it.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(it.end);
    } else laneEnds[lane] = it.end;
    cluster.push({ item: it.item, start: it.start, end: it.end, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  flush();
  return out;
}

/** The fields to change when a block is moved so it starts at `start`. Keeps its length and its timing mode. */
export function movePatch(t: Pick<Task, 'startAt' | 'dueAt'>, start: number): Pick<Task, 'startAt' | 'dueAt' | 'allDay'> {
  if (t.startAt != null) {
    const shift = start - t.startAt;
    return { startAt: start, dueAt: t.dueAt != null ? t.dueAt + shift : null, allDay: false };
  }
  return { startAt: null, dueAt: start, allDay: false };
}

/**
 * The fields to change when a block's bottom edge is dragged to `end`.
 * A start-and-end task gets a new end; a deadline task (one time) gets a new estimate, which is its length on the grid.
 */
export function resizePatch(t: Pick<Task, 'startAt' | 'dueAt' | 'estimateMin'>, end: number): Partial<Pick<Task, 'dueAt' | 'estimateMin'>> {
  const span = taskSpan(t);
  if (!span) return {};
  const safeEnd = Math.max(end, span.start + MIN_BLOCK_MIN * MINUTE);
  if (t.startAt != null) return { dueAt: safeEnd };
  return { estimateMin: Math.round((safeEnd - span.start) / MINUTE) };
}

/** Schedule an undated task as a time block starting at `start`, as long as its estimate (or an hour). */
export function schedulePatch(t: Pick<Task, 'estimateMin'>, start: number): Pick<Task, 'startAt' | 'dueAt' | 'allDay'> {
  return { startAt: start, dueAt: start + (t.estimateMin ?? 60) * MINUTE, allDay: false };
}

const GMT_OFFSET = /^(GMT|UTC)[+−-]/;

/**
 * Short name of a time zone ("IST", "EST", "CET"). Locales name zones differently,
 * so try the user's languages, then English locales that know regional names, and fall back to "GMT+5:30".
 */
export function timeZoneAbbr(timeZone?: string, at = Date.now(), locales: readonly string[] = []): string {
  const tz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  let fallback = '';
  for (const locale of [...locales, 'en-US', 'en-IN', 'en-GB', 'en-AU']) {
    try {
      const name = new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: 'short' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value;
      if (!name) continue;
      if (!GMT_OFFSET.test(name)) return name;
      fallback ||= name;
    } catch {
      // Unknown locale or zone: try the next one.
    }
  }
  return fallback || 'UTC';
}
