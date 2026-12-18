import { deadline } from './tasks';
import type { Status, Task } from './types';
import { PRIORITY_RANK } from './types';

/** Columns the Tasks list can be sorted by. "created" and "updated" come from older links and have no header. */
export type TableSortKey = 'title' | 'status' | 'priority' | 'due' | 'category' | 'assignee' | 'created' | 'updated';
export type SortDir = 'asc' | 'desc';

export const TABLE_SORT_KEYS: TableSortKey[] = ['title', 'status', 'priority', 'due', 'category', 'assignee', 'created', 'updated'];

/** The direction a column sorts in when it's first picked. */
export const DEFAULT_DIR: Record<TableSortKey, SortDir> = {
  title: 'asc',
  status: 'asc',
  priority: 'asc',
  due: 'asc',
  category: 'asc',
  assignee: 'asc',
  created: 'desc',
  updated: 'desc',
};

/** In progress first, then to do, then done. */
const STATUS_RANK: Record<Status, number> = { in_progress: 0, todo: 1, done: 2 };

export interface SortContext {
  categoryName: (id: string) => string | undefined;
  assigneeName: (id: string) => string | undefined;
}

/**
 * Sort rows for the Tasks table. Empty values (no due date, no category) stay at the bottom in
 * both directions, and ties fall back to due date, then priority, so the order is stable.
 */
export function sortTable(tasks: readonly Task[], key: TableSortKey, dir: SortDir, ctx: SortContext): Task[] {
  const value = (t: Task): number | string | null => {
    switch (key) {
      case 'title':
        return t.title.toLowerCase();
      case 'status':
        return STATUS_RANK[t.status];
      case 'priority':
        return PRIORITY_RANK[t.priority];
      case 'due':
        return deadline(t);
      case 'category':
        return t.categoryId ? (ctx.categoryName(t.categoryId)?.toLowerCase() ?? null) : null;
      case 'assignee':
        return ctx.assigneeName(t.assigneeId)?.toLowerCase() ?? null;
      case 'created':
        return t.createdAt;
      case 'updated':
        return t.updatedAt;
    }
  };
  const sign = dir === 'asc' ? 1 : -1;
  const due = (t: Task) => deadline(t) ?? Number.POSITIVE_INFINITY;
  return tasks
    .map((t) => ({ t, v: value(t) }))
    .sort((a, b) => {
      if (a.v !== b.v) {
        if (a.v == null) return 1;
        if (b.v == null) return -1;
        const c = typeof a.v === 'string' ? a.v.localeCompare(b.v as string) : a.v - (b.v as number);
        if (c !== 0) return c * sign;
      }
      return due(a.t) - due(b.t) || PRIORITY_RANK[a.t.priority] - PRIORITY_RANK[b.t.priority] || a.t.seq - b.t.seq;
    })
    .map((x) => x.t);
}
