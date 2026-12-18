import { describe, expect, test } from 'vitest';
import { daySummary, durationShort, findFreeSlot, mergeIntervals } from '../../src/app/lib/agenda';
import { MINUTE, formatWeekRangeShort } from '../../src/app/lib/dates';
import type { AgendaItem } from '../../src/app/lib/agenda';
import type { Task } from '../../src/app/lib/types';

const DAY = new Date(2027, 0, 7).getTime(); // Thursday
const at = (h: number, m = 0) => DAY + (h * 60 + m) * MINUTE;
const BEFORE = DAY - 86_400_000; // "now" the day before, so nothing on DAY is in the past
const block = (h1: number, m1: number, h2: number, m2: number) => ({ start: at(h1, m1), end: at(h2, m2) });
const item = (h1: number, m1: number, h2: number, m2: number): AgendaItem => ({
  task: { id: `${h1}${m1}` } as Task,
  ...block(h1, m1, h2, m2),
  minutes: (at(h2, m2) - at(h1, m1)) / MINUTE,
});

describe('findFreeSlot', () => {
  test('empty day: the whole working day', () => {
    expect(findFreeSlot([], DAY, { now: BEFORE })).toEqual({ start: at(8), end: at(18) });
  });

  test('skips gaps shorter than 30 minutes and returns the first long enough one', () => {
    const busy = [block(8, 0, 11, 0), block(11, 15, 12, 0), block(12, 30, 13, 15), block(15, 0, 15, 30)];
    expect(findFreeSlot(busy, DAY, { now: BEFORE })).toEqual({ start: at(12), end: at(12, 30) });
    expect(findFreeSlot(busy, DAY, { now: BEFORE, minMinutes: 45 })).toEqual({ start: at(13, 15), end: at(15) });
  });

  test('overlapping blocks are merged before looking for gaps', () => {
    const busy = [block(8, 0, 12, 0), block(9, 0, 10, 0), block(11, 30, 17, 45)];
    expect(findFreeSlot(busy, DAY, { now: BEFORE })).toBeNull();
  });

  test('a fully booked day has no slot', () => {
    expect(findFreeSlot([block(7, 0, 19, 0)], DAY, { now: BEFORE })).toBeNull();
  });

  test('never offers time that has passed, rounded up to the quarter hour', () => {
    expect(findFreeSlot([], DAY, { now: at(13, 2) })).toEqual({ start: at(13, 15), end: at(18) });
    expect(findFreeSlot([], DAY, { now: at(17, 50) })).toBeNull();
    expect(findFreeSlot([], DAY, { now: DAY + 2 * 86_400_000 })).toBeNull();
  });

  test('respects custom working hours', () => {
    expect(findFreeSlot([block(9, 0, 10, 0)], DAY, { now: BEFORE, startHour: 9, endHour: 11 })).toEqual({ start: at(10), end: at(11) });
  });
});

describe('mergeIntervals', () => {
  test('unions touching and overlapping intervals', () => {
    expect(mergeIntervals([block(10, 0, 11, 0), block(9, 0, 10, 0), block(13, 0, 14, 0), block(13, 30, 13, 45)])).toEqual([block(9, 0, 11, 0), block(13, 0, 14, 0)]);
  });
});

describe('daySummary and durationShort', () => {
  test('counts events and busy time once for overlaps', () => {
    expect(daySummary(0, [])).toBe('No events');
    expect(daySummary(1, [])).toBe('1 event');
    expect(daySummary(2, [item(10, 0, 11, 0), item(10, 30, 11, 0)])).toBe('2 events · 1 hour');
    expect(daySummary(4, [item(10, 0, 11, 0), item(11, 15, 12, 0), item(12, 30, 13, 15), item(15, 0, 15, 30)])).toBe('4 events · 3 hours');
    expect(daySummary(1, [item(10, 0, 10, 45)])).toBe('1 event · 45 min');
  });

  test('formats durations', () => {
    expect(durationShort(45)).toBe('45 min');
    expect(durationShort(60)).toBe('1 hr');
    expect(durationShort(90)).toBe('1 hr 30 min');
  });
});

describe('formatWeekRangeShort', () => {
  const norm = (s: string) => s.replace(/[\u2009\u202f\u00a0]/g, ' ');
  const r = (a: Date, b: Date, locale: string) => norm(formatWeekRangeShort(a.getTime(), b.getTime(), locale));
  test('same month, across months and across years, in locale order', () => {
    expect(r(new Date(2026, 11, 14), new Date(2026, 11, 20), 'en-US')).toBe('Dec 14 – 20');
    expect(r(new Date(2026, 11, 14), new Date(2026, 11, 20), 'en-GB')).toBe('14 – 20 Dec');
    expect(r(new Date(2026, 10, 30), new Date(2026, 11, 6), 'en-US')).toBe('Nov 30 – Dec 6');
    expect(r(new Date(2026, 11, 28), new Date(2027, 0, 3), 'en-US')).toBe('Dec 28, 2026 – Jan 3, 2027');
  });
});
