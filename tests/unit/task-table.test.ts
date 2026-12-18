import { describe, expect, test } from 'vitest';
import { formatDueShort } from '../../src/app/lib/dates';
import { makeSeed } from '../../src/app/lib/seed';
import { sortTable } from '../../src/app/lib/task-table';
import type { Task } from '../../src/app/lib/types';

// Friday 18 December 2026, 09:00 local time.
const NOW = new Date(2026, 11, 18, 9, 0, 0).getTime();
const seed = makeSeed({ id: 'me', name: 'Test User', email: 'test@example.com', title: '' }, NOW);
let seq = 0;
function task(over: Partial<Task>): Task {
  seq += 1;
  return { ...seed.tasks[0], id: `t${seq}`, seq, dependsOn: [], subtasks: [], recurrence: null, status: 'todo', type: 'one_time', priority: 'medium', dueAt: null, allDay: false, categoryId: null, assigneeId: 'me', deletedAt: null, ...over } as Task;
}
const names: Record<string, string> = { a: 'Personal', b: 'Work', me: 'Me', z: 'Zoe' };
const ctx = { categoryName: (id: string) => names[id], assigneeName: (id: string) => names[id] };
const titles = (ts: Task[]) => ts.map((t) => t.title);

describe('sortTable', () => {
  const early = task({ title: 'Early', dueAt: NOW + 1000 });
  const late = task({ title: 'Late', dueAt: NOW + 5000 });
  const none = task({ title: 'None' });

  test('due date sorts both ways and keeps undated tasks last', () => {
    expect(titles(sortTable([none, late, early], 'due', 'asc', ctx))).toEqual(['Early', 'Late', 'None']);
    expect(titles(sortTable([none, early, late], 'due', 'desc', ctx))).toEqual(['Late', 'Early', 'None']);
  });

  test('status puts in progress first, done last', () => {
    const rows = [task({ title: 'D', status: 'done' }), task({ title: 'T', status: 'todo' }), task({ title: 'P', status: 'in_progress' })];
    expect(titles(sortTable(rows, 'status', 'asc', ctx))).toEqual(['P', 'T', 'D']);
    expect(titles(sortTable(rows, 'status', 'desc', ctx))).toEqual(['D', 'T', 'P']);
  });

  test('priority ascending means most important first', () => {
    const rows = [task({ title: 'Low', priority: 'low' }), task({ title: 'Urgent', priority: 'urgent' }), task({ title: 'High', priority: 'high' })];
    expect(titles(sortTable(rows, 'priority', 'asc', ctx))).toEqual(['Urgent', 'High', 'Low']);
  });

  test('category sorts by name with uncategorised last; assignee by name', () => {
    const rows = [task({ title: 'None' }), task({ title: 'Work', categoryId: 'b' }), task({ title: 'Personal', categoryId: 'a' })];
    expect(titles(sortTable(rows, 'category', 'asc', ctx))).toEqual(['Personal', 'Work', 'None']);
    expect(titles(sortTable(rows, 'category', 'desc', ctx))).toEqual(['Work', 'Personal', 'None']);
    const people = [task({ title: 'Z', assigneeId: 'z' }), task({ title: 'M', assigneeId: 'me' })];
    expect(titles(sortTable(people, 'assignee', 'asc', ctx))).toEqual(['M', 'Z']);
  });

  test('title sort is case-insensitive and does not mutate the input', () => {
    const rows = [task({ title: 'beta' }), task({ title: 'Alpha' })];
    expect(titles(sortTable(rows, 'title', 'asc', ctx))).toEqual(['Alpha', 'beta']);
    expect(titles(rows)).toEqual(['beta', 'Alpha']);
  });
});

describe('formatDueShort', () => {
  // Day and time order follow the user's locale, so build the expected strings with the same formatters.
  const day = (d: Date, year = false) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) }).format(d);
  const hour = (d: Date) => new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(d);

  test('names nearby days and drops :00 minutes', () => {
    const today11 = new Date(2026, 11, 18, 11, 0);
    expect(formatDueShort(today11.getTime(), false, NOW)).toBe(`Today, ${hour(today11)}`);
    expect(formatDueShort(new Date(2026, 11, 19, 9, 30).getTime(), false, NOW)).toMatch(/^Tomorrow, 9:30\s(AM|a\.?m\.?)$/i);
  });

  test('uses a short date further out, with the year only when it differs', () => {
    const later = new Date(2026, 11, 24, 9, 0);
    expect(formatDueShort(later.getTime(), false, NOW)).toBe(`${day(later)}, ${hour(later)}`);
    expect(formatDueShort(later.getTime(), true, NOW)).toBe(day(later));
    const nextYear = new Date(2027, 0, 4, 9, 0);
    expect(formatDueShort(nextYear.getTime(), true, NOW)).toBe(day(nextYear, true));
  });
});
