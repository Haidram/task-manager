import { describe, expect, test } from 'vitest';
import { DAY, dateKey } from '../../src/app/lib/dates';
import { parseQuickAdd } from '../../src/app/lib/nlp';
import { describeRecurrence, nextOccurrence } from '../../src/app/lib/recurrence';
import { makeSeed } from '../../src/app/lib/seed';
import { blockers, computeInsights, isOverdue, matchesFilter, EMPTY_FILTER, progress, sortTasks, suggestPlan, wouldCreateCycle } from '../../src/app/lib/tasks';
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
