import { formatDueShort } from '../lib/dates';
import { categoriesById, membersById } from '../lib/store';
import { isDueToday, isOverdue } from '../lib/tasks';
import type { Priority, Task } from '../lib/types';
import { PRIORITY_LABEL, SELF_ID } from '../lib/types';
import { categoryColorVar } from '../ui/primitives';

/** Small text cells shared by the Tasks list and board. */

export const PRIORITY_TEXT: Record<Priority, string> = {
  urgent: 'text-danger',
  high: 'text-priority-high',
  medium: 'text-priority-medium',
  low: 'text-secondary',
};

export const assigneeLabel = (id: string) => (id === SELF_ID ? 'Me' : (membersById.value.get(id)?.name ?? 'Unassigned'));

export function PriorityText({ priority }: { priority: Priority }) {
  return (
    <span class={PRIORITY_TEXT[priority]}>
      {PRIORITY_LABEL[priority]}
      <span class="sr-only"> priority</span>
    </span>
  );
}

export function DueText({ task }: { task: Task }) {
  if (task.dueAt == null)
    return (
      <span class="text-mute">
        <span aria-hidden="true">—</span>
        <span class="sr-only">No due date</span>
      </span>
    );
  const overdue = isOverdue(task);
  const tone = overdue ? 'text-priority-high' : isDueToday(task) ? 'text-ink' : 'text-secondary';
  return (
    <span class={`whitespace-nowrap tabular-nums ${tone}`}>
      {formatDueShort(task.dueAt, task.allDay)}
      {overdue && <span class="sr-only"> (overdue)</span>}
    </span>
  );
}

export function CategoryText({ task }: { task: Task }) {
  const cat = task.categoryId ? categoriesById.value.get(task.categoryId) : null;
  if (!cat)
    return (
      <span class="text-mute">
        <span aria-hidden="true">—</span>
        <span class="sr-only">No category</span>
      </span>
    );
  return <span style={{ color: categoryColorVar(cat) }}>{cat.name}</span>;
}
