import { calendarColor, calendarLabel, eventOf, openCalendarItem } from '../lib/calendar-view';
import { formatTime } from '../lib/dates';
import { completeTask } from '../lib/store';
import { isDone, isOverdue } from '../lib/tasks';
import type { Task } from '../lib/types';
import { Icon } from '../ui/icons';

export function EntryMark({ task, size = 13 }: { task: Task; size?: number }) {
  const color = calendarColor(task);
  if (eventOf(task))
    return (
      <span data-entry-icon="" style={{ color }} class="inline-flex shrink-0 items-center justify-center" aria-hidden="true">
        <Icon name="calendar" size={size} />
      </span>
    );
  const done = isDone(task);
  return (
    <input
      aria-label={(done ? 'Reopen ' : 'Complete ') + task.title}
      type="checkbox"
      class="cal-check"
      style={{ '--mark': color }}
      checked={done}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        e.currentTarget.checked = done;
        completeTask(task.id);
      }}
    />
  );
}

export function Warning({ task }: { task: Task }) {
  return !eventOf(task) && isOverdue(task) ? (
    <span title="Overdue" class="mr-1 inline-flex shrink-0 items-center align-[-1px] text-danger">
      <Icon name="alert" size={12} />
      <span class="sr-only">Overdue: </span>
    </span>
  ) : null;
}

export function CalendarEntry({
  task,
  full = false,
  compact = false,
  onOpen,
  hint,
  duration,
  drag,
}: {
  task: Task;
  full?: boolean;
  compact?: boolean;
  onOpen?: () => void;
  hint?: string;
  duration?: string;
  drag?: (id: string | null) => void;
}) {
  const event = eventOf(task);
  const done = isDone(task);
  const at = full && !event ? (task.dueAt ?? task.startAt) : (task.startAt ?? task.dueAt);
  const time = task.allDay ? 'All day' : at == null ? '' : formatTime(at);
  const shortTime =
    task.allDay
      ? ''
      : at == null
        ? ''
        : new Date(at).getMinutes() === 0
          ? new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(at)
          : formatTime(at);
  const label = calendarLabel(task);
  const color = calendarColor(task);

  if (compact) {
    return (
      <div
        class="cal-entry cal-entry-chip"
        data-external={event ? '' : undefined}
        data-done={done ? '' : undefined}
        style={{ '--entry': color }}
      >
        <div class="flex min-w-0 items-center gap-1.5">
          <EntryMark task={task} size={11} />
          <span class="cal-entry-label min-w-0 flex-1 truncate text-[10.5px] leading-[13px] font-medium">{label}</span>
          {event && shortTime && <span class="shrink-0 text-[10.5px] leading-[13px] text-secondary tabular-nums">{shortTime}</span>}
        </div>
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
          class={`block w-full min-w-0 truncate text-left text-[12px] leading-[16px] font-medium text-ink ${drag && !event ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} ${done ? 'line-through' : ''}`}
          type="button"
          title={`${label} · ${task.title}${time ? ` · ${time}` : ''}`}
          aria-label={hint}
          onClick={(e) => {
            e.stopPropagation();
            if (onOpen) onOpen();
            else openCalendarItem(task);
          }}
        >
          <Warning task={task} />
          {task.title}
        </button>
      </div>
    );
  }

  return (
    <div
      class={`cal-entry ${full ? 'items-start! px-2.5! py-2!' : ''}`}
      data-external={event ? '' : undefined}
      data-done={done ? '' : undefined}
      style={{ '--entry': color }}
    >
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
        class={`min-w-0 flex-1 text-left ${drag && !event ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
        type="button"
        title={`${label} · ${task.title}${time ? ` · ${time}` : ''}`}
        aria-label={hint}
        onClick={(e) => {
          e.stopPropagation();
          if (onOpen) onOpen();
          else openCalendarItem(task);
        }}
      >
        <span class="flex items-center justify-between gap-1.5 text-[11px] leading-[13px] text-secondary">
          <span class={`cal-entry-label font-medium ${full ? '[overflow-wrap:anywhere]' : 'truncate'}`}>{label}</span>
          {(event || full || hint) && time && (
            <span class="shrink-0 tabular-nums">
              {time}
              {duration && ` · ${duration}`}
            </span>
          )}
        </span>
        <span
          class={`block font-medium text-ink ${full ? 'mt-0.5 text-sm leading-snug [overflow-wrap:anywhere]' : 'truncate text-xs leading-[15px]'} ${done ? 'line-through' : ''}`}
        >
          <Warning task={task} />
          {task.title}
        </span>
      </button>
    </div>
  );
}
