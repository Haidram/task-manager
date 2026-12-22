import { fromDateKey } from './dates';
import { type DueFilter, EMPTY_FILTER, type TaskFilter } from './tasks';
import { PRIORITIES, PRIORITY_LABEL, type Priority, SELF_ID } from './types';

/*
 * The Tasks page filters: defaults, the URL round-trip, the active count and the chips under the toolbar.
 * Pure, so the popover, the toolbar and the tests agree.
 */

/** The Tasks page shows every status by default; "open" is still available from the status menu. */
export const DEFAULT_FILTER: TaskFilter = { ...EMPTY_FILTER, status: 'any' };

/** Filters edited in the Filters popover (search and status have their own toolbar controls). */
export const POPOVER_KEYS = ['priority', 'category', 'assignee', 'due'] as const;
export type PopoverKey = (typeof POPOVER_KEYS)[number];

export const DUE_LABEL: Record<DueFilter, string> = {
  any: 'Any time',
  overdue: 'Overdue',
  today: 'Today',
  week: 'This week',
  none: 'No date',
  custom: 'Custom range',
  'today-plan': "Today's tasks",
  focus: 'Focus tasks',
};
export const DUE_OPTIONS: DueFilter[] = ['any', 'overdue', 'today', 'week', 'none', 'custom', 'today-plan', 'focus'];

const STATUSES = ['any', 'open', 'todo', 'in_progress', 'done'];
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Parse the filter from URL params, ignoring anything malformed. */
export function readFilterParams(get: (key: string) => string | null): TaskFilter {
  const status = get('status');
  const priority = get('priority');
  const due = get('due') as DueFilter | null;
  const date = (k: string) => {
    const v = get(k) ?? '';
    return DATE_KEY.test(v) ? v : '';
  };
  return {
    q: get('q') ?? '',
    status: status && STATUSES.includes(status) ? (status as TaskFilter['status']) : DEFAULT_FILTER.status,
    priority: priority && PRIORITIES.includes(priority as Priority) ? (priority as Priority) : 'any',
    category: get('category') || 'any',
    assignee: get('assignee') || 'any',
    due: due && DUE_OPTIONS.includes(due) ? due : 'any',
    from: due === 'custom' ? date('from') : '',
    to: due === 'custom' ? date('to') : '',
  };
}

/** URL params for a filter; defaults are removed so a clean URL means no filter. */
export function filterParams(f: TaskFilter): Record<string, string | null> {
  const custom = f.due === 'custom';
  return {
    q: f.q || null,
    status: f.status === DEFAULT_FILTER.status ? null : f.status,
    priority: f.priority === 'any' ? null : f.priority,
    category: f.category === 'any' ? null : f.category,
    assignee: f.assignee === 'any' ? null : f.assignee,
    due: f.due === 'any' ? null : f.due,
    from: custom && f.from ? f.from : null,
    to: custom && f.to ? f.to : null,
  };
}

export const isActive = (f: TaskFilter, k: PopoverKey) => f[k] !== DEFAULT_FILTER[k];
export const activeCount = (f: TaskFilter) => POPOVER_KEYS.filter((k) => isActive(f, k)).length;

/** The same filter with one popover filter back at its default. */
export function withoutFilter(f: TaskFilter, k: PopoverKey): TaskFilter {
  return k === 'due' ? { ...f, due: 'any', from: '', to: '' } : { ...f, [k]: DEFAULT_FILTER[k] };
}

/** The popover filters back at their defaults; search and status are kept. */
export const resetPopover = (f: TaskFilter): TaskFilter => ({ ...f, priority: 'any', category: 'any', assignee: 'any', due: 'any', from: '', to: '' });

const short = (key: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(fromDateKey(key));

/** "Dec 1 – Dec 5", "From Dec 1", "Until Dec 5" or "Custom range". */
export function customRangeLabel(from: string, to: string): string {
  if (from && to) return from === to ? short(from) : `${short(from)} – ${short(to)}`;
  if (from) return `From ${short(from)}`;
  if (to) return `Until ${short(to)}`;
  return DUE_LABEL.custom;
}

export interface FilterNames {
  category: (id: string) => string | undefined;
  member: (id: string) => string | undefined;
}

/** One removable chip per active popover filter. */
export function filterChips(f: TaskFilter, names: FilterNames): { key: PopoverKey; label: string }[] {
  const out: { key: PopoverKey; label: string }[] = [];
  if (isActive(f, 'priority')) out.push({ key: 'priority', label: `Priority: ${PRIORITY_LABEL[f.priority as Priority] ?? f.priority}` });
  if (isActive(f, 'category')) out.push({ key: 'category', label: `Category: ${f.category === 'none' ? 'Uncategorised' : (names.category(f.category) ?? 'Deleted category')}` });
  if (isActive(f, 'assignee')) out.push({ key: 'assignee', label: `Assignee: ${f.assignee === SELF_ID ? 'Me' : (names.member(f.assignee) ?? 'Unknown')}` });
  if (isActive(f, 'due')) out.push({ key: 'due', label: `Due: ${f.due === 'custom' ? customRangeLabel(f.from, f.to) : DUE_LABEL[f.due]}` });
  return out;
}
