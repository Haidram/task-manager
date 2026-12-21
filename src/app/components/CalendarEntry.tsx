import { calendarColor, calendarLabel, eventOf, openCalendarItem } from '../lib/calendar-view';
import { formatTime } from '../lib/dates';
import { completeTask } from '../lib/store';
import { isDone, isOverdue } from '../lib/tasks';
import type { Task } from '../lib/types';
import { Icon } from '../ui/icons';

export function EntryMark({ task }: { task: Task }) {
  const color = calendarColor(task);
  if (eventOf(task))
    return (
      <span style={{ color }} class="shrink-0">
        <Icon name="calendar" size={14} />
      </span>
    );
  return (
    <input
      aria-label={(isDone(task) ? 'Reopen ' : 'Complete ') + task.title}
      type="checkbox"
      class="cal-check"
      style={{ '--mark': color }}
      checked={isDone(task)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        e.currentTarget.checked = isDone(task);
        completeTask(task.id);
      }}
    />
  );
}
export function Warning({ task }: { task: Task }) {
  return !eventOf(task) && isOverdue(task) ? (
    <span title="Overdue" class="mr-1 text-danger">
      !
    </span>
  ) : null;
}
export function CalendarEntry({
  task,
  full = false,
  onOpen,
  hint,
  duration,
  drag,
}: {
  task: Task;
  full?: boolean;
  onOpen?: () => void;
  hint?: string;
  duration?: string;
  drag?: (id: string | null) => void;
}) {
  const event = eventOf(task);
  const at = full && !event ? (task.dueAt ?? task.startAt) : (task.startAt ?? task.dueAt);
  const time = task.allDay ? 'All day' : at == null ? '' : formatTime(at);
  const label = calendarLabel(task);
  return (
    <div class={`cal-entry ${isDone(task) ? 'opacity-60' : ''}`} style={{ '--entry': calendarColor(task) }}>
      <EntryMark task={task} />
      <button
        draggable={!!drag && !event}
        onDragStart={(e) => {
          if (event || !drag) {
            e.preventDefault();
            return;
          }
          drag(task.id);
          e.dataTransfer?.setData('text/plain', task.id);
        }}
        onDragEnd={() => drag?.(null)}
        class={`min-w-0 flex-1 text-left ${drag && !event ? 'cursor-grab' : ''}`}
        type="button"
        title={`${label} · ${task.title} ${time}`}
        aria-label={hint}
        onClick={(e) => {
          e.stopPropagation();
          if (onOpen) onOpen();
          else openCalendarItem(task);
        }}
      >
        <span class="flex items-center justify-between gap-1 text-[11px] leading-[13px] text-secondary">
          <span class={full ? '[overflow-wrap:anywhere]' : 'truncate'}>{label}</span>
          {(event || full || hint) && (
            <span class="shrink-0 tabular-nums">
              {time}
              {duration && ` · ${duration}`}
            </span>
          )}
        </span>
        <span
          class={`block font-medium text-ink ${full ? 'text-sm [overflow-wrap:anywhere]' : 'truncate text-xs leading-[15px]'}${isDone(task) ? ' line-through' : ''}`}
        >
          <Warning task={task} />
          {task.title}
        </span>
      </button>
    </div>
  );
}
