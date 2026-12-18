import { describe, expect, test } from 'vitest';
import { DAY, dateKey } from '../../src/app/lib/dates';
import { applyQuickAddSuggestion, parseQuickAdd, quickAddSuggestions, quickAddDatePhrase, removeQuickAddToken, setQuickAddDate } from '../../src/app/lib/nlp';
import { describeRecurrence, nextOccurrence } from '../../src/app/lib/recurrence';
import { makeSeed } from '../../src/app/lib/seed';
import { blockers, computeInsights, isOverdue, localMomentum, matchesFilter, EMPTY_FILTER, progress, sortTasks, suggestPlan, todayOverview, wouldCreateCycle } from '../../src/app/lib/tasks';
import { bucketSeries, change, dayToMs } from '../../src/app/lib/periods';
import type { Task } from '../../src/app/lib/types';

// Wednesday 10 June 2026, 09:00 local time.
const NOW = new Date(2026, 5, 10, 9, 0, 0).getTime();
const profile = { id: 'me', name: 'Test User', email: 'test@example.com', title: '' };
const seed = makeSeed(profile, NOW);
const ctx = { categories: seed.categories, members: seed.members, now: NOW };

function task(over: Partial<Task>): Task {
  return { ...seed.tasks[0], id: 'x', dependsOn: [], subtasks: [], recurrence: null, status: 'todo', type: 'one_time', deletedAt: null, ...over } as Task;
}

describe('natural language quick add', () => {
  test('extracts date, time, category, priority and assignee', () => {
    const p = parseQuickAdd('Review budget tomorrow 2pm #work !p1 @diego', ctx);
    expect(p.title).toBe('Review budget');
    expect(p.priority).toBe('urgent');
    expect(p.categoryId).toBe('cat-work');
    expect(p.assigneeId).toBe('m-diego');
    expect(p.allDay).toBe(false);
    const due = new Date(p.dueAt as number);
    expect(dateKey(due)).toBe('2026-06-11');
    expect(due.getHours()).toBe(14);
  });

  test('matches category names without case and parses self, low priority, and a timed date', () => {
    const p = parseQuickAdd('Review Friday 2pm #WoRk !low @me', ctx);
    expect(p.title).toBe('Review');
    expect(p.categoryId).toBe('cat-work');
    expect(p.priority).toBe('low');
    expect(p.assigneeId).toBe('me');
    expect(p.allDay).toBe(false);
    expect(new Date(p.dueAt as number).getHours()).toBe(14);
    expect(p.tokens.map((token) => token.kind)).toEqual(['priority', 'category', 'assignee', 'date']);
  });

  test('date without a time is all-day', () => {
    const p = parseQuickAdd('Renew passport friday', ctx);
    expect(p.title).toBe('Renew passport');
    expect(p.allDay).toBe(true);
    expect(dateKey(p.dueAt as number)).toBe('2026-06-12');
  });

  test('repeat phrases are not turned into recurrence by quick add', () => {
    const p = parseQuickAdd('Team sync every week', ctx);
    expect(p).not.toHaveProperty('recurrence');
    expect(p.title).toBe('Team sync every week');
  });

  test('unknown category becomes a new category name', () => {
    const p = parseQuickAdd('Buy milk #errands', ctx);
    expect(p.categoryId).toBeNull();
    expect(p.newCategoryName).toBe('Errands');
  });

  test('plain text stays as the title', () => {
    const p = parseQuickAdd('Think about the roadmap', ctx);
    expect(p.title).toBe('Think about the roadmap');
    expect(p.dueAt).toBeNull();
  });

  test('numeric priorities map !1/!2/!3 to high/medium/low', () => {
    expect(parseQuickAdd('Review !1', ctx).priority).toBe('high');
    expect(parseQuickAdd('Review !2', ctx).priority).toBe('medium');
    expect(parseQuickAdd('Review !3', ctx).priority).toBe('low');
    expect(parseQuickAdd('Review !HIGH', ctx).priority).toBe('high');
    expect(parseQuickAdd('Review !medium', ctx).priority).toBe('medium');
    expect(parseQuickAdd('Review !p1', ctx).priority).toBe('urgent');
  });

  test('parses the Figma example and reports exact source offsets', () => {
    const input = 'Review budget Friday 2pm #work !high @me';
    const p = parseQuickAdd(input, ctx);
    expect(p.title).toBe('Review budget');
    expect(p.priority).toBe('high');
    expect(p.categoryId).toBe('cat-work');
    expect(p.assigneeId).toBe('me');
    expect(new Date(p.dueAt as number).getHours()).toBe(14);
    for (const token of p.tokens) expect(input.slice(token.start, token.end)).toBe(token.raw);
  });

  test('unknown assignees and bare punctuation stay in the title', () => {
    const p = parseQuickAdd('Email @nobody about !important', ctx);
    expect(p.assigneeId).toBeNull();
    expect(p.priority).toBeNull();
    expect(p.title).toBe('Email @nobody about !important');
  });

  test('removing a chip strips exactly that token from the input', () => {
    const input = 'Review budget Friday 2pm #work !high @me';
    const p = parseQuickAdd(input, ctx);
    const remove = (kind: string) => removeQuickAddToken(input, p.tokens.find((t) => t.kind === kind) as (typeof p.tokens)[number]);
    expect(remove('category')).toBe('Review budget Friday 2pm !high @me');
    expect(remove('priority')).toBe('Review budget Friday 2pm #work @me');
    expect(remove('assignee')).toBe('Review budget Friday 2pm #work !high');
    expect(remove('date')).toBe('Review budget #work !high @me');
    const after = parseQuickAdd(remove('date'), ctx);
    expect(after.dueAt).toBeNull();
    expect(after.title).toBe('Review budget');
  });

  test('chip removal targets the parsed occurrence, not an earlier substring', () => {
    const input = 'Fix #workflow docs #work';
    const p = parseQuickAdd(input, ctx);
    // "#workflow" is the first #tag, so it is the detected category; removing it must leave "#work" alone.
    const cat = p.tokens.find((t) => t.kind === 'category');
    expect(cat?.raw).toBe('#workflow');
    expect(removeQuickAddToken(input, cat as NonNullable<typeof cat>)).toBe('Fix docs #work');
    const q = parseQuickAdd('Plan #work !high', ctx);
    const pri = q.tokens.find((t) => t.kind === 'priority');
    expect(removeQuickAddToken('Plan #work !high', pri as NonNullable<typeof pri>)).toBe('Plan #work');
  });

  test('string form of removeQuickAddToken still removes the first match', () => {
    expect(removeQuickAddToken('Review Friday #work !high @me', '#work')).toBe('Review Friday !high @me');
    expect(removeQuickAddToken('Review Friday #work !high @me', 'Friday')).toBe('Review #work !high @me');
    expect(removeQuickAddToken('Review', 'missing')).toBe('Review');
  });
});

describe('quick add date picker', () => {
  const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m, d, h, min).getTime();
  test('writes phrases the parser reads back to the same moment', () => {
    const cases: [number, boolean][] = [
      [at(2026, 5, 10), false],
      [at(2026, 5, 11, 15), true],
      [at(2026, 5, 23, 10, 15), true],
      [at(2026, 11, 31), false],
      [at(2027, 0, 4, 9), true],
      [at(2026, 5, 3), false], // earlier this year needs the year, or it would roll forward
    ];
    for (const [when, withTime] of cases) {
      const p = parseQuickAdd(`Call vendor ${quickAddDatePhrase(when, withTime, NOW)}`, ctx);
      expect(p.title).toBe('Call vendor');
      expect(p.allDay).toBe(!withTime);
      expect(p.dueAt).toBe(when);
    }
    expect(quickAddDatePhrase(at(2026, 5, 11, 15), true, NOW)).toBe('tomorrow at 3pm');
    expect(quickAddDatePhrase(at(2026, 5, 23, 10, 15), true, NOW)).toBe('Jun 23 at 10:15am');
  });

  test('replaces the existing date and keeps the other details', () => {
    const text = 'Review budget friday 2pm #work !high';
    const before = parseQuickAdd(text, ctx);
    const token = before.tokens.find((t) => t.kind === 'date');
    const next = setQuickAddDate(text, token, at(2026, 5, 11, 9), true, NOW);
    expect(next).toBe('Review budget #work !high tomorrow at 9am');
    const after = parseQuickAdd(next, ctx);
    expect(after.title).toBe('Review budget');
    expect(after.priority).toBe('high');
    expect(after.dueAt).toBe(at(2026, 5, 11, 9));
    expect(setQuickAddDate('Pay rent', undefined, at(2026, 5, 10), false, NOW)).toBe('Pay rent today');
  });

  test('writes a start and end the parser reads back, including past midnight', () => {
    const cases: [number, number][] = [
      [at(2026, 5, 11, 15), at(2026, 5, 11, 15, 45)],
      [at(2026, 5, 23, 10, 15), at(2026, 5, 23, 11)],
      [at(2027, 0, 4, 23, 30), at(2027, 0, 5, 0, 15)],
    ];
    for (const [start, end] of cases) {
      const p = parseQuickAdd(`Standup ${quickAddDatePhrase(start, true, NOW, end)}`, ctx);
      expect(p.title).toBe('Standup');
      expect(p.startAt).toBe(start);
      expect(p.dueAt).toBe(end);
    }
    expect(quickAddDatePhrase(at(2026, 5, 11, 15), true, NOW, at(2026, 5, 11, 15, 45))).toBe('tomorrow from 3pm to 3:45pm');
  });
});

describe('quick add suggestions', () => {
  const at = (input: string) => quickAddSuggestions(input, input.length, ctx);
  const labels = (input: string) => at(input)?.options.map((o) => o.label);

  test('"#" lists categories, prefix matches first, with a create option for new names', () => {
    expect(labels('Plan #')).toEqual(['Work', 'Product', 'Marketing', 'Personal', 'Health']);
    expect(labels('Plan #p')).toEqual(['Product', 'Personal', 'Create “P”']);
    expect(labels('Plan #work')).toEqual(['Work']);
    expect(labels('Plan #errands')).toEqual(['Create “Errands”']);
    expect(at('Plan #')?.kind).toBe('category');
  });

  test('"!" lists priorities and understands numeric aliases', () => {
    expect(labels('Plan !')).toEqual(['Urgent', 'High', 'Medium', 'Low']);
    expect(labels('Plan !h')).toEqual(['High']);
    expect(labels('Plan !1')).toEqual(['High']);
    expect(at('Plan !zz')).toBeNull();
  });

  test('"@" lists Me first, then team members by first or last name', () => {
    expect(labels('Plan @')?.[0]).toBe('Me');
    expect(labels('Plan @di')).toEqual(['Diego Ramos']);
    expect(labels('Plan @ram')).toEqual(['Diego Ramos']);
    expect(at('Plan @di')?.options[0]?.insert).toBe('@diego');
  });

  test('plain words suggest dates only from 3 letters and only when no date is set', () => {
    expect(at('Call to')).toBeNull();
    expect(labels('Call tom')).toEqual(['Tomorrow']);
    expect(labels('Call fri')).toEqual(['Friday']);
    expect(labels('Call nex')).toEqual(['Next week']);
    expect(at('Call tom')?.options[0]?.at).toBe(new Date(2026, 5, 11).getTime());
    expect(at('Call friday tom')).toBeNull();
    expect(at('Call budget')).toBeNull();
  });

  test('uses the token under the caret, not just the end of the text', () => {
    const input = 'Plan #pr review';
    const s = quickAddSuggestions(input, 'Plan #pr'.length, ctx);
    expect(s?.kind).toBe('category');
    expect(s?.options[0]?.label).toBe('Product');
    expect(quickAddSuggestions(input, input.length, ctx)).toBeNull();
  });

  test('accepting replaces the whole token and leaves the caret after a space', () => {
    const input = 'Plan #pr review';
    const s = quickAddSuggestions(input, 'Plan #pr'.length, ctx);
    const out = applyQuickAddSuggestion(input, s as NonNullable<typeof s>, { insert: '#product' });
    expect(out.text).toBe('Plan #product review');
    expect(out.text.slice(0, out.caret)).toBe('Plan #product ');
    expect(parseQuickAdd(out.text, ctx).categoryId).toBe('cat-product');
  });

  test('multi-word category names are typed and parsed as slugs', () => {
    const cats = [...ctx.categories, { id: 'cat-deep', name: 'Deep Work', color: 'blue' as const }];
    const s = quickAddSuggestions('Focus #deep', 11, { ...ctx, categories: cats });
    expect(s?.options[0]?.insert).toBe('#deep-work');
    expect(parseQuickAdd('Focus #deep-work', { ...ctx, categories: cats }).categoryId).toBe('cat-deep');
  });
});

describe('recurrence', () => {
  test('daily, monthly (clamped) and yearly', () => {
    const base = new Date(2026, 0, 31, 10).getTime();
    expect(dateKey(nextOccurrence(base, { freq: 'daily', interval: 2 }))).toBe('2026-02-02');
    expect(dateKey(nextOccurrence(base, { freq: 'monthly', interval: 1 }))).toBe('2026-02-28');
    expect(dateKey(nextOccurrence(base, { freq: 'yearly', interval: 1 }))).toBe('2027-01-31');
  });

  test('weekly on selected days wraps to next week', () => {
    const wed = new Date(2026, 5, 10, 8).getTime();
    expect(dateKey(nextOccurrence(wed, { freq: 'weekly', interval: 1, byWeekday: [1, 5] }))).toBe('2026-06-12');
    const fri = new Date(2026, 5, 12, 8).getTime();
    expect(dateKey(nextOccurrence(fri, { freq: 'weekly', interval: 1, byWeekday: [1, 5] }))).toBe('2026-06-15');
    expect(dateKey(nextOccurrence(fri, { freq: 'weekly', interval: 2, byWeekday: [1, 5] }))).toBe('2026-06-22');
  });

  test('keeps time of day and describes rules', () => {
    const base = new Date(2026, 5, 10, 7, 30).getTime();
    expect(new Date(nextOccurrence(base, { freq: 'daily', interval: 1 })).getHours()).toBe(7);
    expect(describeRecurrence({ freq: 'weekly', interval: 1, byWeekday: [1, 2, 3, 4, 5] })).toBe('Every weekday');
    expect(describeRecurrence({ freq: 'monthly', interval: 2 })).toBe('Every 2 months');
  });
});

describe('task rules', () => {
  const byId = new Map(seed.tasks.map((t) => [t.id, t]));

  test('dependencies block completion and cycles are rejected', () => {
    const qa = byId.get('t4') as Task; // depends on t3
    expect(blockers(qa, byId).map((t) => t.id)).toEqual(['t3']);
    expect(wouldCreateCycle('t3', 't4', byId)).toBe(true);
    expect(wouldCreateCycle('t4', 't1', byId)).toBe(false);
    expect(wouldCreateCycle('t1', 't1', byId)).toBe(true);
  });

  test('overdue respects all-day deadlines and perpetual tasks', () => {
    const today = new Date(NOW).setHours(0, 0, 0, 0);
    expect(isOverdue(task({ dueAt: today, allDay: true }), NOW)).toBe(false);
    expect(isOverdue(task({ dueAt: today - DAY, allDay: true }), NOW)).toBe(true);
    expect(isOverdue(task({ dueAt: NOW - 1000, allDay: false, type: 'perpetual' }), NOW)).toBe(false);
  });

  test('subtask progress', () => {
    const t = task({ subtasks: [{ id: 'a', title: 'a', done: true, completedAt: 1 }, { id: 'b', title: 'b', done: false, completedAt: null }, { id: 'c', title: 'c', done: false, completedAt: null }] });
    expect(progress(t)).toEqual({ done: 1, total: 3, percent: 33 });
  });

  test('filters hide done and deleted tasks by default', () => {
    expect(matchesFilter(task({ status: 'done' }), EMPTY_FILTER, NOW)).toBe(false);
    expect(matchesFilter(task({ deletedAt: NOW }), { ...EMPTY_FILTER, status: 'any' }, NOW)).toBe(false);
    expect(matchesFilter(task({ title: 'Budget review' }), { ...EMPTY_FILTER, q: 'budget' }, NOW)).toBe(true);
  });

  test('sorting by priority puts urgent first', () => {
    const sorted = sortTasks([task({ id: 'l', priority: 'low' }), task({ id: 'u', priority: 'urgent' }), task({ id: 'm', priority: 'medium' })], 'priority');
    expect(sorted.map((t) => t.id)).toEqual(['u', 'm', 'l']);
  });

  test('daily plan skips blocked tasks, ranks overdue first and respects capacity', () => {
    const plan = suggestPlan(seed.tasks, byId, 240, NOW);
    const ids = plan.map((p) => p.task.id);
    expect(ids).not.toContain('t4');
    expect(plan[0]?.reason).toMatch(/Overdue/);
    expect(plan.reduce((a, p) => a + p.minutes, 0)).toBeLessThanOrEqual(240 + (plan[0]?.minutes ?? 0));
  });

  test('insights count completions in range', () => {
    const r = computeInsights(seed.tasks, 30, NOW, 1);
    expect(r.perDay).toHaveLength(30);
    expect(r.completedCount).toBe(r.perDay.reduce((a, d) => a + d.completed, 0));
    expect(r.onTimeRate).not.toBeNull();
  });
});

describe('home overview', () => {
  const at = (d: number, h: number) => new Date(2026, 5, d, h).getTime();
  const base = { categoryId: null, priority: 'medium' as const, estimateMin: null, plannedFor: null, dueAt: null, allDay: false, completedAt: null, completions: [] };

  test('progress, capacity and 7-day workload', () => {
    const tasks = [
      task({ ...base, id: 'done-today', status: 'done', completedAt: at(10, 8), estimateMin: 60 }),
      task({ ...base, id: 'done-yesterday', status: 'done', completedAt: at(9, 17) }),
      task({ ...base, id: 'due-today', dueAt: at(10, 15), estimateMin: 90 }),
      task({ ...base, id: 'overdue', dueAt: at(8, 12) }), // carries over to today, 30m default
      task({ ...base, id: 'planned-today', plannedFor: '2026-06-10', dueAt: at(14, 9), estimateMin: 45 }),
      task({ ...base, id: 'planned-tomorrow', plannedFor: '2026-06-11', dueAt: at(10, 18), estimateMin: 120 }),
      task({ ...base, id: 'due-friday', dueAt: at(12, 9), estimateMin: 200 }),
      task({ ...base, id: 'unscheduled' }),
      task({ ...base, id: 'trashed', dueAt: at(10, 9), deletedAt: at(9, 9) }),
      task({ ...base, id: 'habit', type: 'perpetual', dueAt: at(9, 9), completions: [at(10, 7), at(10, 8), at(9, 7)] }),
    ];
    const o = todayOverview(tasks, NOW, 240);
    expect(o.doneToday.map((t) => t.id)).toEqual(['done-today']);
    expect(o.loggedToday).toBe(2);
    expect(o.overdue.map((t) => t.id)).toEqual(['overdue']);
    expect(o.dueToday.map((t) => t.id).sort()).toEqual(['due-today', 'planned-tomorrow']);
    expect(o.remaining.map((t) => t.id).sort()).toEqual(['due-today', 'overdue', 'planned-today']);
    expect(o.progress).toEqual({ done: 1, total: 4, ratio: 0.25 });
    expect(o.capacity).toEqual({ capacityMin: 240, scheduledMin: 165, doneMin: 60, availableMin: 15, overMin: 0, unestimated: 1 });
    expect(o.week.map((d) => d.minutes)).toEqual([225, 120, 200, 0, 0, 0, 0]);
    expect(o.week.map((d) => d.count)).toEqual([3, 1, 1, 0, 0, 0, 0]);
    expect(o.pending).toBe(6);
    expect(todayOverview(tasks, NOW, 120).capacity).toMatchObject({ availableMin: 0, overMin: 105 });
  });

  test('a reopened task is pending again, not done', () => {
    const o = todayOverview([task({ ...base, id: 'r', status: 'todo', completedAt: null, plannedFor: '2026-06-10' })], NOW, 360);
    expect(o.progress).toEqual({ done: 0, total: 1, ratio: 0 });
  });
});

describe('insight periods', () => {
  const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / DAY;
  test('server day numbers map to local midnights', () => {
    expect(dateKey(dayToMs(day(2026, 3, 8)))).toBe('2026-03-08');
    expect(new Date(dayToMs(day(2026, 3, 8))).getHours()).toBe(0);
  });

  test('daily series groups into weeks and months', () => {
    // Mon 1 June … Sun 14 June 2026, one completion a day, created on the 1st only.
    const series = Array.from({ length: 14 }, (_, i) => ({ day: day(2026, 6, 1) + i, created: i === 0 ? 5 : 0, completed: 1 }));
    const weeks = bucketSeries(series, day(2026, 6, 1), 'week', 1, dateKey);
    expect(weeks.map((b) => [b.label, b.completed, b.created])).toEqual([
      ['2026-06-01', 7, 5],
      ['2026-06-08', 7, 0],
    ]);
    const sundayWeeks = bucketSeries(series, day(2026, 6, 1), 'week', 0, dateKey);
    expect(sundayWeeks.map((b) => b.completed)).toEqual([6, 7, 1]);
    expect(bucketSeries(series, day(2026, 6, 8), 'month', 1, dateKey).map((b) => [b.label, b.completed])).toEqual([['2026-06-01', 7]]);
  });

  test('change against the previous period', () => {
    expect(change(15, 10)).toBeCloseTo(0.5);
    expect(change(0, 0)).toBe(0);
    expect(change(3, 0)).toBeNull();
    expect(change(null, 4)).toBeNull();
  });
});

describe('home momentum (local)', () => {
  const at = (d: number, h: number) => new Date(2026, 5, d, h).getTime();
  test('7-day counts, previous week, on-time rate and streak; reopened and trashed tasks do not count', () => {
    const base = { categoryId: null, estimateMin: null, plannedFor: null, allDay: false, completions: [], deletedAt: null };
    const tasks = [
      task({ ...base, id: 'a', status: 'done', completedAt: at(10, 8), dueAt: at(10, 12) }),
      task({ ...base, id: 'b', status: 'done', completedAt: at(9, 8), dueAt: at(8, 12) }),
      task({ ...base, id: 'c', status: 'done', completedAt: at(8, 8), dueAt: null }),
      task({ ...base, id: 'prev', status: 'done', completedAt: at(2, 8), dueAt: null }),
      task({ ...base, id: 'reopened', status: 'todo', completedAt: null, dueAt: null }),
      task({ ...base, id: 'trashed', status: 'done', completedAt: at(10, 9), dueAt: null, deletedAt: at(10, 10) }),
      // A perpetual log on the 7th extends the streak.
      task({ ...base, id: 'habit', type: 'perpetual', status: 'todo', completedAt: null, dueAt: null, completions: [at(7, 7)] }),
    ];
    const m = localMomentum(tasks, NOW);
    expect(m.days.map((d) => d.completed)).toEqual([0, 0, 0, 0, 1, 1, 1]);
    expect(m.current).toBe(3);
    expect(m.previous).toBe(1);
    expect(m.onTimeRate).toBe(0.5);
    expect(m.streak).toBe(4);
  });
});
