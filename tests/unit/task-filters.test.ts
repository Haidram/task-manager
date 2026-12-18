import { describe, expect, test } from 'vitest';
import { makeSeed } from '../../src/app/lib/seed';
import { activeCount, customRangeLabel, DEFAULT_FILTER, filterChips, filterParams, readFilterParams, resetPopover, withoutFilter } from '../../src/app/lib/task-filters';
import { matchesFilter, type TaskFilter } from '../../src/app/lib/tasks';
import type { Task } from '../../src/app/lib/types';

// Friday 18 December 2026, 09:00 local time.
const NOW = new Date(2026, 11, 18, 9, 0, 0).getTime();
const at = (m: number, d: number, h = 12) => new Date(2026, m - 1, d, h).getTime();
const seed = makeSeed({ id: 'me', name: 'Test User', email: 'test@example.com', title: '' }, NOW);
let seq = 0;
function task(over: Partial<Task>): Task {
  seq += 1;
  return { ...seed.tasks[0], id: `t${seq}`, seq, dependsOn: [], subtasks: [], recurrence: null, status: 'todo', type: 'one_time', priority: 'medium', dueAt: null, allDay: false, categoryId: null, assigneeId: 'me', deletedAt: null, completedAt: null, ...over } as Task;
}
const f = (over: Partial<TaskFilter>): TaskFilter => ({ ...DEFAULT_FILTER, ...over });
const match = (t: Task, over: Partial<TaskFilter>, weekStart: 0 | 1 = 1) => matchesFilter(t, f(over), NOW, weekStart);

describe('due filters', () => {
  test('this week follows the week start setting', () => {
    const mon14 = task({ dueAt: at(12, 14) });
    const sun20 = task({ dueAt: at(12, 20) });
    const sun13 = task({ dueAt: at(12, 13) });
    const mon21 = task({ dueAt: at(12, 21) });
    // Monday start: Mon 14 – Sun 20.
    expect([mon14, sun20, sun13, mon21].map((t) => match(t, { due: 'week' }))).toEqual([true, true, false, false]);
    // Sunday start: Sun 13 – Sat 19.
    expect([mon14, sun20, sun13, mon21].map((t) => match(t, { due: 'week' }, 0))).toEqual([true, false, true, false]);
    expect(match(task({ dueAt: null }), { due: 'week' })).toBe(false);
  });

  test('custom range is inclusive of both days and can be open-ended', () => {
    const t = (d: number, h = 12) => task({ dueAt: at(12, d, h) });
    const range = { due: 'custom' as const, from: '2026-12-10', to: '2026-12-12' };
    expect(match(t(10, 0), range)).toBe(true);
    expect(match(t(12, 23), range)).toBe(true);
    expect(match(t(9, 23), range)).toBe(false);
    expect(match(t(13, 0), range)).toBe(false);
    expect(match(t(30), { due: 'custom', from: '2026-12-10', to: '' })).toBe(true);
    expect(match(t(1), { due: 'custom', from: '', to: '2026-12-10' })).toBe(true);
    expect(match(task({ dueAt: null }), { due: 'custom', from: '', to: '' })).toBe(false);
  });

  test('overdue, today and no date', () => {
    expect(match(task({ dueAt: NOW - 3600_000 }), { due: 'overdue' })).toBe(true);
    expect(match(task({ dueAt: at(12, 18, 17) }), { due: 'today' })).toBe(true);
    expect(match(task({ dueAt: at(12, 18, 17) }), { due: 'none' })).toBe(false);
  });
});

describe('combined filters', () => {
  test('every active filter must match', () => {
    const t = task({ priority: 'high', categoryId: 'work', assigneeId: 'me', dueAt: at(12, 18, 17) });
    expect(match(t, { priority: 'high', category: 'work', assignee: 'me', due: 'today' })).toBe(true);
    expect(match(t, { priority: 'high', category: 'home' })).toBe(false);
    expect(match(t, { assignee: 'zoe' })).toBe(false);
    expect(match(task({ categoryId: null }), { category: 'none' })).toBe(true);
  });
});

describe('URL round trip', () => {
  const params = (p: Record<string, string>) => (k: string) => p[k] ?? null;

  test('defaults leave the URL clean', () => {
    expect(Object.values(filterParams(DEFAULT_FILTER)).every((v) => v === null)).toBe(true);
    expect(readFilterParams(params({}))).toEqual(DEFAULT_FILTER);
  });

  test('applied filters survive a reload', () => {
    const applied = f({ priority: 'high', category: 'c1', assignee: 'me', due: 'custom', from: '2026-12-01', to: '2026-12-05', status: 'open', q: 'brief' });
    const url = Object.fromEntries(Object.entries(filterParams(applied)).filter(([, v]) => v != null)) as Record<string, string>;
    expect(url).toEqual({ q: 'brief', status: 'open', priority: 'high', category: 'c1', assignee: 'me', due: 'custom', from: '2026-12-01', to: '2026-12-05' });
    expect(readFilterParams(params(url))).toEqual(applied);
  });

  test('malformed values fall back to defaults', () => {
    const r = readFilterParams(params({ priority: 'extreme', due: 'someday', status: 'archived', from: '2026-12-01' }));
    expect(r).toEqual(DEFAULT_FILTER);
    expect(readFilterParams(params({ due: 'custom', from: 'tomorrow', to: '2026-12-05' }))).toMatchObject({ due: 'custom', from: '', to: '2026-12-05' });
  });

  test('range dates are dropped unless the due filter is custom', () => {
    expect(filterParams(f({ due: 'today', from: '2026-12-01' })).from).toBeNull();
  });
});

describe('count, chips and reset', () => {
  const names = { category: (id: string) => ({ c1: 'Work' })[id], member: (id: string) => ({ zoe: 'Zoe' })[id] };

  test('the toolbar counts popover filters only', () => {
    expect(activeCount(f({ q: 'x', status: 'open' }))).toBe(0);
    expect(activeCount(f({ priority: 'high', due: 'week' }))).toBe(2);
  });

  test('one chip per active filter, with readable labels', () => {
    expect(filterChips(f({ priority: 'high', category: 'c1', assignee: 'me', due: 'overdue' }), names).map((c) => c.label)).toEqual([
      'Priority: High',
      'Category: Work',
      'Assignee: Me',
      'Due: Overdue',
    ]);
    expect(filterChips(f({ category: 'none', assignee: 'zoe' }), names).map((c) => c.label)).toEqual(['Category: Uncategorised', 'Assignee: Zoe']);
    expect(filterChips(f({ category: 'gone' }), names)[0]?.label).toBe('Category: Deleted category');
  });

  test('custom range labels', () => {
    expect(customRangeLabel('', '')).toBe('Custom range');
    expect(customRangeLabel('2026-12-01', '2026-12-01')).toMatch(/1/);
    expect(customRangeLabel('2026-12-01', '')).toMatch(/^From /);
    expect(customRangeLabel('', '2026-12-05')).toMatch(/^Until /);
    expect(customRangeLabel('2026-12-01', '2026-12-05')).toContain(' – ');
  });

  test('removing a chip and reset all keep search and status', () => {
    const applied = f({ q: 'brief', status: 'open', priority: 'high', due: 'custom', from: '2026-12-01', to: '2026-12-05' });
    expect(withoutFilter(applied, 'due')).toEqual({ ...applied, due: 'any', from: '', to: '' });
    expect(withoutFilter(applied, 'priority').priority).toBe('any');
    expect(resetPopover(applied)).toEqual(f({ q: 'brief', status: 'open' }));
  });
});
