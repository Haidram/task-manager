import { type SortContext, type SortDir, sortTable, type TableSortKey } from './task-table';
import { sortTasks } from './tasks';
import type { Status, Task } from './types';
import { STATUSES } from './types';

/** The board adds a "manual" order (drag position) to the table's sort keys. It's the board's default. */
export type BoardSortKey = TableSortKey | 'manual';

export interface BoardColumn {
  status: Status;
  tasks: Task[];
  /** Completed tasks left off the Done column (it only shows the most recent ones). */
  hidden: number;
}

/** Done keeps the most recently completed tasks so the column stays short. */
export const DONE_LIMIT = 25;

export function boardColumns(tasks: readonly Task[], key: BoardSortKey, dir: SortDir, ctx: SortContext, doneLimit = DONE_LIMIT): BoardColumn[] {
  return STATUSES.map((status) => {
    let col = tasks.filter((t) => t.status === status);
    let hidden = 0;
    if (status === 'done' && col.length > doneLimit) {
      hidden = col.length - doneLimit;
      const keep = new Set([...col].sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0)).slice(0, doneLimit).map((t) => t.id));
      col = col.filter((t) => keep.has(t.id));
    }
    return { status, tasks: key === 'manual' ? sortTasks(col, 'manual') : sortTable(col, key, dir, ctx), hidden };
  });
}

/** Where a card sits on the board: its column and index in that column. */
export interface BoardSlot {
  status: Status;
  index: number;
}

/**
 * The next slot for a keyboard move. Up/Down reorder within the column; Left/Right move to the
 * neighbouring column. In manual order the card keeps roughly the same row. On a sorted board a card
 * that changes column goes to the end (the sort places it on drop), and it can only be reordered in
 * its own column. Returns null at an edge.
 */
export function keyboardSlot(columns: readonly BoardColumn[], from: BoardSlot, key: string, origin: BoardSlot, sorted: boolean): BoardSlot | null {
  const ci = columns.findIndex((c) => c.status === from.status);
  const col = columns[ci];
  if (!col) return null;
  const lockedRow = sorted && from.status !== origin.status;
  switch (key) {
    case 'ArrowUp':
      return !lockedRow && from.index > 0 ? { status: from.status, index: from.index - 1 } : null;
    case 'ArrowDown':
      // `columns` is the preview, so the moving card is counted in its current column.
      return !lockedRow && from.index < col.tasks.length - 1 ? { status: from.status, index: from.index + 1 } : null;
    case 'ArrowLeft':
    case 'ArrowRight': {
      const next = columns[ci + (key === 'ArrowLeft' ? -1 : 1)];
      if (!next) return null;
      if (!sorted) return { status: next.status, index: Math.min(from.index, next.tasks.length) };
      return { status: next.status, index: next.status === origin.status ? origin.index : next.tasks.length };
    }
    default:
      return null;
  }
}

/** The id the card should be placed before when it lands at `index` of `status` (null = end of column). */
export function beforeIdAt(columns: readonly BoardColumn[], movingId: string, slot: BoardSlot): string | null {
  const rest = columns.find((c) => c.status === slot.status)?.tasks.filter((t) => t.id !== movingId) ?? [];
  return rest[slot.index]?.id ?? null;
}

/** Show `movingId` at `slot` without changing any data: used while a card is picked up with the keyboard. */
export function previewColumns(columns: readonly BoardColumn[], movingId: string, slot: BoardSlot): BoardColumn[] {
  const task = columns.flatMap((c) => c.tasks).find((t) => t.id === movingId);
  if (!task) return [...columns];
  return columns.map((c) => {
    const tasks = c.tasks.filter((t) => t.id !== movingId);
    if (c.status === slot.status) tasks.splice(Math.min(slot.index, tasks.length), 0, task);
    return { ...c, tasks };
  });
}
