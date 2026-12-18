import { describe, expect, test } from 'vitest';
import { MINUTE } from '../../src/app/lib/dates';
import {
  HOUR_PX,
  atMinutes,
  layoutOverlaps,
  minutesInDay,
  minutesToPx,
  movePatch,
  pxToMinutes,
  resizePatch,
  schedulePatch,
  snapMinutes,
  taskSpan,
  timeZoneAbbr,
} from '../../src/app/lib/time-grid';

const day = new Date(2026, 11, 14).getTime(); // Mon 14 Dec 2026, local midnight
const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m).getTime();
const ev = (id: string, h1: number, m1: number, h2: number, m2: number) => ({ item: id, start: at(h1, m1), end: at(h2, m2) });
const byId = <T extends { item: string }>(list: T[]) => Object.fromEntries(list.map((p) => [p.item, p]));

describe('time ↔ pixel helpers', () => {
  test('an hour is 45px and 15 minutes is 11.25px', () => {
    expect(HOUR_PX).toBe(45);
    expect(minutesToPx(60)).toBe(45);
    expect(minutesToPx(15)).toBe(11.25);
    expect(minutesToPx(9 * 60 + 30)).toBe(427.5);
  });

  test('pixels convert back to minutes', () => {
    expect(pxToMinutes(45)).toBe(60);
    expect(pxToMinutes(11.25)).toBe(15);
    expect(pxToMinutes(minutesToPx(517))).toBeCloseTo(517);
  });

  test('snapping rounds to the 15-minute grid', () => {
    expect(snapMinutes(7)).toBe(0);
    expect(snapMinutes(8)).toBe(15);
    expect(snapMinutes(29, 'floor')).toBe(15);
    expect(snapMinutes(16, 'ceil')).toBe(30);
    expect(snapMinutes(pxToMinutes(100))).toBe(135); // 133.3 min → 2:15
  });

  test('minutesInDay and atMinutes use wall-clock time', () => {
    expect(minutesInDay(at(9, 15), day)).toBe(555);
    expect(atMinutes(day, 555)).toBe(at(9, 15));
    // Clamped to the day it is drawn in.
    expect(minutesInDay(at(9) - 24 * 60 * MINUTE, day)).toBe(0);
    expect(minutesInDay(at(9) + 24 * 60 * MINUTE, day)).toBe(24 * 60);
  });
});

describe('taskSpan', () => {
  test('start and end tasks use both times', () => {
    expect(taskSpan({ startAt: at(9), dueAt: at(10, 30), estimateMin: null })).toEqual({ start: at(9), end: at(10, 30) });
  });
  test('deadline tasks last their estimate, or 30 minutes', () => {
    expect(taskSpan({ startAt: null, dueAt: at(9), estimateMin: 45 })).toEqual({ start: at(9), end: at(9, 45) });
    expect(taskSpan({ startAt: null, dueAt: at(9), estimateMin: null })).toEqual({ start: at(9), end: at(9, 30) });
  });
  test('blocks are at least 15 minutes and undated tasks have none', () => {
    expect(taskSpan({ startAt: at(9), dueAt: at(9, 5), estimateMin: null })?.end).toBe(at(9, 15));
    expect(taskSpan({ startAt: null, dueAt: null, estimateMin: 30 })).toBeNull();
  });
});

describe('layoutOverlaps', () => {
  test('events that do not overlap keep the full width', () => {
    const out = byId(layoutOverlaps([ev('a', 9, 0, 10, 0), ev('b', 10, 0, 11, 0)]));
    expect(out.a).toMatchObject({ lane: 0, lanes: 1 });
    expect(out.b).toMatchObject({ lane: 0, lanes: 1 });
  });

  test('two overlapping events sit side by side', () => {
    const out = byId(layoutOverlaps([ev('a', 9, 0, 10, 0), ev('b', 9, 30, 10, 30)]));
    expect(out.a).toMatchObject({ lane: 0, lanes: 2 });
    expect(out.b).toMatchObject({ lane: 1, lanes: 2 });
  });

  test('a chain of overlaps shares one lane count and reuses free lanes', () => {
    // a overlaps b, b overlaps c, a and c don't: c can take a's lane.
    const out = byId(layoutOverlaps([ev('a', 9, 0, 10, 0), ev('b', 9, 30, 11, 0), ev('c', 10, 0, 11, 30)]));
    expect(out.a).toMatchObject({ lane: 0, lanes: 2 });
    expect(out.b).toMatchObject({ lane: 1, lanes: 2 });
    expect(out.c).toMatchObject({ lane: 0, lanes: 2 });
  });

  test('a busy morning does not narrow an unrelated afternoon event', () => {
    const out = byId(layoutOverlaps([ev('a', 9, 0, 10, 0), ev('b', 9, 0, 10, 0), ev('c', 9, 0, 10, 0), ev('d', 14, 0, 15, 0)]));
    expect([out.a?.lanes, out.b?.lanes, out.c?.lanes]).toEqual([3, 3, 3]);
    expect(new Set([out.a?.lane, out.b?.lane, out.c?.lane])).toEqual(new Set([0, 1, 2]));
    expect(out.d).toMatchObject({ lane: 0, lanes: 1 });
  });

  test('input order does not matter and longer events take the first lane', () => {
    const out = byId(layoutOverlaps([ev('short', 9, 0, 9, 30), ev('long', 9, 0, 12, 0)]));
    expect(out.long?.lane).toBe(0);
    expect(out.short?.lane).toBe(1);
  });

  test('an empty day lays out nothing', () => {
    expect(layoutOverlaps([])).toEqual([]);
  });
});

describe('patches', () => {
  test('moving a start-and-end task keeps its length', () => {
    expect(movePatch({ startAt: at(9), dueAt: at(10, 30) }, at(13))).toEqual({ startAt: at(13), dueAt: at(14, 30), allDay: false });
  });
  test('moving a deadline task moves the deadline', () => {
    expect(movePatch({ startAt: null, dueAt: at(9) }, at(11, 15))).toEqual({ startAt: null, dueAt: at(11, 15), allDay: false });
  });
  test('resizing a start-and-end task changes its end, never above 15 minutes', () => {
    expect(resizePatch({ startAt: at(9), dueAt: at(10), estimateMin: null }, at(11))).toEqual({ dueAt: at(11) });
    expect(resizePatch({ startAt: at(9), dueAt: at(10), estimateMin: null }, at(8))).toEqual({ dueAt: at(9, 15) });
  });
  test('resizing a deadline task changes its estimate', () => {
    expect(resizePatch({ startAt: null, dueAt: at(9), estimateMin: 30 }, at(10, 15))).toEqual({ estimateMin: 75 });
  });
  test('scheduling an undated task makes a block as long as its estimate', () => {
    expect(schedulePatch({ estimateMin: 45 }, at(9))).toEqual({ startAt: at(9), dueAt: at(9, 45), allDay: false });
    expect(schedulePatch({ estimateMin: null }, at(9))).toEqual({ startAt: at(9), dueAt: at(10), allDay: false });
  });
});

describe('timeZoneAbbr', () => {
  test('names India Standard Time "IST" rather than an offset', () => {
    expect(timeZoneAbbr('Asia/Kolkata', Date.UTC(2026, 11, 14))).toBe('IST');
  });
  test('uses regional abbreviations where they exist', () => {
    expect(timeZoneAbbr('America/New_York', Date.UTC(2026, 11, 14))).toBe('EST');
  });
  test('falls back to a GMT offset', () => {
    expect(timeZoneAbbr('Asia/Kathmandu', Date.UTC(2026, 11, 14))).toMatch(/^GMT\+5:45$/);
  });
});
