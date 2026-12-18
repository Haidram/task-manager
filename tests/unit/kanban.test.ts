import { describe, expect, test } from 'vitest';
import { beforeIdAt, boardColumns, keyboardSlot, previewColumns } from '../../src/app/lib/kanban';
import { makeSeed } from '../../src/app/lib/seed';
import type { Task } from '../../src/app/lib/types';

const NOW = new Date(2026, 11, 18, 9, 0, 0).getTime();
const seed = makeSeed({ id: 'me', name: 'Test User', email: 'test@example.com', title: '' }, NOW);
let seq = 0;
function task(over: Partial<Task>): Task {
  seq += 1;
  return { ...seed.tasks[0], id: `t${seq}`, seq, dependsOn: [], subtasks: [], recurrence: null, status: 'todo', type: 'one_time', priority: 'medium', dueAt: null, allDay: false, categoryId: null, assigneeId: 'me', deletedAt: null, completedAt: null, ...over } as Task;
}
const ctx = { categoryName: () => undefined, assigneeName: () => undefined };
const ids = (ts: Task[]) => ts.map((t) => t.id);

const a = task({ id: 'a', position: 1, dueAt: NOW + 3000 });
const b = task({ id: 'b', position: 2, dueAt: NOW + 1000 });
const c = task({ id: 'c', position: 3 });
const p = task({ id: 'p', status: 'in_progress', position: 1 });
const d = task({ id: 'd', status: 'done', position: 1, completedAt: NOW });
const all = [c, b, a, p, d];

describe('boardColumns', () => {
  test('groups by status in board order, manual order by position', () => {
    const cols = boardColumns(all, 'manual', 'asc', ctx);
    expect(cols.map((col) => col.status)).toEqual(['todo', 'in_progress', 'done']);
    expect(ids(cols[0]?.tasks ?? [])).toEqual(['a', 'b', 'c']);
    expect(ids(cols[1]?.tasks ?? [])).toEqual(['p']);
  });

  test('applies the table sort when one is picked', () => {
    expect(ids(boardColumns(all, 'due', 'asc', ctx)[0]?.tasks ?? [])).toEqual(['b', 'a', 'c']);
  });

  test('Done keeps only the most recently completed tasks', () => {
    const done = [1, 2, 3].map((i) => task({ id: `d${i}`, status: 'done', position: i, completedAt: NOW + i }));
    const col = boardColumns(done, 'manual', 'asc', ctx, 2)[2];
    expect(ids(col?.tasks ?? [])).toEqual(['d2', 'd3']);
    expect(col?.hidden).toBe(1);
  });
});

describe('keyboard moves', () => {
  const cols = boardColumns(all, 'manual', 'asc', ctx);
  const origin = { status: 'todo' as const, index: 1 };

  test('up and down reorder within the column, stopping at the edges', () => {
    expect(keyboardSlot(cols, { status: 'todo', index: 1 }, 'ArrowUp', origin, false)).toEqual({ status: 'todo', index: 0 });
    expect(keyboardSlot(cols, { status: 'todo', index: 0 }, 'ArrowUp', origin, false)).toBeNull();
    expect(keyboardSlot(cols, { status: 'todo', index: 2 }, 'ArrowDown', origin, false)).toBeNull();
  });

  test('left and right change column, keeping the row in manual order', () => {
    expect(keyboardSlot(cols, { status: 'todo', index: 2 }, 'ArrowRight', origin, false)).toEqual({ status: 'in_progress', index: 1 });
    expect(keyboardSlot(cols, { status: 'todo', index: 0 }, 'ArrowLeft', origin, false)).toBeNull();
  });

  test('on a sorted board a card that changes column goes to the end and only reorders at home', () => {
    expect(keyboardSlot(cols, origin, 'ArrowRight', origin, true)).toEqual({ status: 'in_progress', index: 1 });
    const away = previewColumns(cols, 'b', { status: 'in_progress', index: 1 });
    expect(keyboardSlot(away, { status: 'in_progress', index: 1 }, 'ArrowUp', origin, true)).toBeNull();
    expect(keyboardSlot(away, { status: 'in_progress', index: 1 }, 'ArrowLeft', origin, true)).toEqual(origin);
    expect(keyboardSlot(cols, origin, 'ArrowDown', origin, true)).toEqual({ status: 'todo', index: 2 });
  });

  test('preview and drop target agree', () => {
    const slot = { status: 'in_progress' as const, index: 0 };
    const preview = previewColumns(cols, 'b', slot);
    expect(ids(preview[0]?.tasks ?? [])).toEqual(['a', 'c']);
    expect(ids(preview[1]?.tasks ?? [])).toEqual(['b', 'p']);
    expect(beforeIdAt(cols, 'b', slot)).toBe('p');
    expect(beforeIdAt(cols, 'a', { status: 'todo', index: 2 })).toBeNull();
    expect(beforeIdAt(cols, 'c', { status: 'todo', index: 0 })).toBe('a');
  });
});
