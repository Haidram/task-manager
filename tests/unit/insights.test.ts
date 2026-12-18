import { describe, expect, test } from 'vitest';
import { type Analytics, buildAnalytics } from '../../src/server/analytics';
import { activitySeries, compareCount, deadlineSplit, formatRange, formatSpan, habits, isEmptyInsights, kpis, labelEvery, periodBounds, periodWords, yTicks } from '../../src/app/lib/insights';

/** Day number of a UTC calendar date (the server's local-day numbering). */
const dayOf = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86_400_000;
const TODAY = dayOf(2026, 12, 17); // Thursday 17 Dec 2026
const HOUR = 3_600_000;

/** The Figma frame's week: Fri 11 – Thu 17 Dec. */
function figmaWeek(): Analytics {
  const created = [2, 1, 1, 4, 3, 2, 2];
  const completed = [1, 1, 0, 3, 2, 3, 2];
  return buildAnalytics({
    tz: 'UTC',
    days: 7,
    today: TODAY,
    created: [...created.map((n, i) => ({ day: TODAY - 6 + i, n })), { day: TODAY - 10, n: 4 }],
    completions: [
      ...completed.map((n, i) => ({ day: TODAY - 6 + i, cat: null, priority: 'medium', n, with_due: 0, on_time: 0, cycle_ms: 0, cycle_n: 0 })).filter((c) => c.n > 0),
      // Previous week: 9 completed.
      { day: TODAY - 9, cat: null, priority: 'low', n: 9, with_due: 0, on_time: 0, cycle_ms: 0, cycle_n: 0 },
    ],
    // 10 deadlines passed this week: 9 done, 7 of them by the deadline; 1 of them recurring and met.
    deadlines: [
      { cur: 1, rec: 0, due: 9, done: 8, met: 6 },
      { cur: 1, rec: 1, due: 1, done: 1, met: 1 },
    ],
    events: [{ cur: 1, type: 'rescheduled', n: 3, tasks: 2, later: 2 }],
    activeDays: [TODAY - 3, TODAY - 2, TODAY - 1, TODAY, TODAY - 40, TODAY - 41, TODAY - 42, TODAY - 43, TODAY - 44, TODAY - 45, TODAY - 46, TODAY - 47],
    occurrences: [],
  });
}

describe('period words and ranges', () => {
  test('phrases per range', () => {
    expect(periodWords(7)).toEqual({ current: 'this week', previous: 'last week' });
    expect(periodWords(30)).toEqual({ current: 'in the last 30 days', previous: 'the previous 30 days' });
    expect(periodWords(365).previous).toBe('the year before');
  });

  test('date range formats like the header', () => {
    expect(formatRange(new Date(2026, 11, 11).getTime(), new Date(2026, 11, 17).getTime())).toBe('Dec 11–17, 2026');
    expect(formatRange(new Date(2026, 10, 18).getTime(), new Date(2026, 11, 17).getTime())).toBe('Nov 18 – Dec 17, 2026');
    expect(formatRange(new Date(2025, 11, 18).getTime(), new Date(2026, 11, 17).getTime())).toBe('Dec 18, 2025 – Dec 17, 2026');
    expect(formatRange(new Date(2026, 11, 17).getTime(), new Date(2026, 11, 17).getTime())).toBe('Dec 17, 2026');
  });

  test('period bounds come from the server day numbers', () => {
    const { start, end } = periodBounds(figmaWeek());
    expect(formatRange(start, end)).toBe('Dec 11–17, 2026');
  });
});

describe('KPIs', () => {
  test('match the Figma week', () => {
    expect(kpis(figmaWeek())).toEqual([
      { label: 'Created', value: '15', sub: 'New tasks this week' },
      { label: 'Completed', value: '12', sub: '3 more than last week' },
      { label: 'Due tasks completed', value: '90%', sub: '9 of 10 due tasks finished' },
      { label: 'On time', value: '70%', sub: '7 of 10 finished by deadline' },
    ]);
  });

  test('comparison wording', () => {
    expect(compareCount(5, 7, 'last week')).toBe('2 fewer than last week');
    expect(compareCount(4, 4, 'the previous 30 days')).toBe('Same as the previous 30 days');
  });

  test('no deadlines shows a dash, not 0%', () => {
    const k = kpis(buildAnalytics({ tz: 'UTC', days: 30, today: TODAY, created: [], completions: [], deadlines: [], events: [], activeDays: [], occurrences: [] }));
    expect(k[2]).toEqual({ label: 'Due tasks completed', value: '—', sub: 'No deadlines passed yet' });
    expect(k[0]?.sub).toBe('New tasks in the last 30 days');
  });
});

describe('deadline breakdown', () => {
  test('on time, late and still overdue add up to the deadlines passed', () => {
    expect(deadlineSplit(figmaWeek().current)).toEqual({ passed: 10, done: 9, onTime: 7, late: 2, overdue: 1 });
  });

  test('all still open', () => {
    const a = buildAnalytics({ tz: 'UTC', days: 7, today: TODAY, created: [], completions: [], deadlines: [{ cur: 1, rec: 0, due: 3, done: 0, met: 0 }], events: [], activeDays: [], occurrences: [] });
    expect(deadlineSplit(a.current)).toEqual({ passed: 3, done: 0, onTime: 0, late: 0, overdue: 3 });
  });

  test('rounding of the completion ratio never breaks the totals', () => {
    for (const [due, done, met] of [
      [7, 3, 1],
      [3, 1, 1],
      [11, 11, 4],
      [97, 33, 32],
    ] as const) {
      const a = buildAnalytics({ tz: 'UTC', days: 7, today: TODAY, created: [], completions: [], deadlines: [{ cur: 1, rec: 0, due, done, met }], events: [], activeDays: [], occurrences: [] });
      expect(deadlineSplit(a.current)).toEqual({ passed: due, done, onTime: met, late: done - met, overdue: due - done });
    }
  });
});

describe('timing and habits', () => {
  test('durations', () => {
    expect(formatSpan(null)).toBe('—');
    expect(formatSpan(20_000)).toBe('< 1 min');
    expect(formatSpan(45 * 60_000)).toBe('45 min');
    expect(formatSpan(3 * HOUR + 24 * 60_000)).toBe('3 h 24 min');
    expect(formatSpan(5 * HOUR)).toBe('5 h');
    expect(formatSpan(53 * HOUR)).toBe('2 d 5 h');
  });

  test('match the Figma strip', () => {
    const a = figmaWeek();
    a.current.avgCompletionMs = 3 * HOUR + 24 * 60_000;
    const h = habits(a);
    expect(h.map((x) => [x.value, x.sub])).toEqual([
      ['3 h 24 min', 'From creation to completion'],
      ['3', 'Across 2 tasks'],
      ['4 days', 'Best this year • 8 days'],
      ['1 of 1', 'Completed on schedule'],
    ]);
  });

  test('singulars and empty values', () => {
    const a = buildAnalytics({ tz: 'UTC', days: 7, today: TODAY, created: [], completions: [], deadlines: [], events: [{ cur: 1, type: 'rescheduled', n: 1, tasks: 1, later: 0 }], activeDays: [TODAY], occurrences: [] });
    expect(habits(a).map((x) => [x.value, x.sub])).toEqual([
      ['—', 'From creation to completion'],
      ['1', 'Across 1 task'],
      ['1 day', 'Best this year • 1 day'],
      ['—', 'No repeating deadlines'],
    ]);
  });
});

describe('task activity chart', () => {
  test('one bar pair per day, labelled like the axis', () => {
    const bars = activitySeries(figmaWeek(), 'day', 1);
    expect(bars.map((b) => b.label)).toEqual(['Fri 11', 'Sat 12', 'Sun 13', 'Mon 14', 'Tue 15', 'Wed 16', 'Thu 17']);
    expect(bars.map((b) => b.created)).toEqual([2, 1, 1, 4, 3, 2, 2]);
    expect(bars.map((b) => b.completed)).toEqual([1, 1, 0, 3, 2, 3, 2]);
    expect(bars[0]?.title).toBe('Friday, Dec 11');
  });

  test('weekly groups by the week start and keeps the totals', () => {
    const mon = activitySeries(figmaWeek(), 'week', 1);
    expect(mon.map((b) => [b.label, b.created, b.completed])).toEqual([
      ['Dec 7', 4, 2],
      ['Dec 14', 11, 10],
    ]);
    const sun = activitySeries(figmaWeek(), 'week', 0);
    expect(sun.map((b) => b.label)).toEqual(['Dec 6', 'Dec 13']);
    expect(sun.reduce((a, b) => a + b.created, 0)).toBe(15);
  });

  test('integer ticks', () => {
    expect(yTicks(4)).toEqual([0, 1, 2, 3, 4]);
    expect(yTicks(0)).toEqual([0, 1]);
    expect(yTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(yTicks(23)).toEqual([0, 10, 20, 30]);
    expect(yTicks(2.5)).toEqual([0, 1, 2, 3]);
  });

  test('label thinning', () => {
    expect(labelEvery(7)).toBe(1);
    expect(labelEvery(30)).toBe(4);
    expect(labelEvery(53)).toBe(7);
  });
});

describe('empty state', () => {
  test('a new account has nothing to show', () => {
    expect(isEmptyInsights(buildAnalytics({ tz: 'UTC', days: 7, today: TODAY, created: [], completions: [], deadlines: [], events: [], activeDays: [], occurrences: [] }))).toBe(true);
  });
  test('any activity, even outside the range, is not empty', () => {
    expect(isEmptyInsights(figmaWeek())).toBe(false);
    expect(isEmptyInsights(buildAnalytics({ tz: 'UTC', days: 7, today: TODAY, created: [], completions: [], deadlines: [], events: [], activeDays: [TODAY - 100], occurrences: [] }))).toBe(false);
  });
});
