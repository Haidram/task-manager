import { addDays, formatDue, startOfDay } from '../lib/dates';
import { describeRecurrence } from '../lib/recurrence';
import { categoriesById, completeTask, deleteTasks, membersById, rescheduleTo, setStatus, tasksById, updateTask } from '../lib/store';
import { blockers, isDueToday, isOverdue, progress } from '../lib/tasks';
import type { Task } from '../lib/types';
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL } from '../lib/types';
import { openTask } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { Avatar, CategoryTag, CompleteToggle, IconButton, MenuItem, MenuLabel, MenuSeparator, Popover, PriorityBadge } from '../ui/primitives';

export function DueLabel({ task, empty = 'No date' }: { task: Task; empty?: string }) {
  if (task.dueAt == null) return <span class="text-xs text-mute">{empty}</span>;
  const overdue = isOverdue(task);
  const today = isDueToday(task);
  return (
    <span class={`inline-flex items-center gap-1 text-[13px] font-medium whitespace-nowrap tabular-nums ${overdue ? 'text-danger' : today ? 'text-warning' : 'text-accent'}`}>
      <Icon name={overdue ? 'alert' : 'calendar'} size={13} />
      {formatDue(task.dueAt, task.allDay)}
      {overdue && <span class="sr-only">(overdue)</span>}
    </span>
  );
}

export function TaskFlags({ task }: { task: Task }) {
  const prog = progress(task);
  const blocked = blockers(task, tasksById.value);
  return (
    <>
      {prog.total > 0 && (
        <span class="inline-flex items-center gap-1 text-xs text-mute tabular-nums" title={`${prog.done} of ${prog.total} subtasks done`}>
          <Icon name="tasks" size={12} />
          {prog.done}/{prog.total}
          <span class="sr-only">subtasks, {prog.percent}% complete</span>
        </span>
      )}
      {task.recurrence && (
        <span class="inline-flex items-center text-mute" title={describeRecurrence(task.recurrence)}>
          <Icon name="repeat" size={12} label={describeRecurrence(task.recurrence)} />
        </span>
      )}
      {task.type === 'perpetual' && <span class="rounded border border-divider px-1 text-[11px] text-secondary">Perpetual</span>}
      {blocked.length > 0 && task.status !== 'done' && (
        <span class="inline-flex items-center gap-1 rounded bg-warning-soft px-1.5 text-[11px] font-medium text-warning" title={`Blocked by ${blocked.map((b) => b.title).join(', ')}`}>
          <Icon name="link" size={11} />
          Blocked
        </span>
      )}
    </>
  );
}

export function TaskMenu({ calendar, task, size = 'sm', sheet = false, triggerClass, triggerIcon = 'more', info }: { calendar?:boolean; task: Task; size?: 'sm' | 'md'; sheet?: boolean; triggerClass?: string; triggerIcon?: IconName; info?: string }) {
  const today = startOfDay(Date.now()).getTime();
  return (
    <Popover
      label={`Actions for “${task.title}”`}
      width={230}
      panelClass={calendar?"cal-panel cal-menu":undefined}
      sheetQuery={calendar?"(max-width: 767px)":undefined}
      sheet={sheet}
      trigger={(p) => (
        <IconButton icon={triggerIcon} size={size} label={`Actions for “${task.title}”`} class={triggerClass} {...p} onClick={(e: MouseEvent) => {
          e.stopPropagation();
          p.onClick();
        }} />
      )}
    >
      {(close) => (
        <>
          {info && <MenuLabel>{info}</MenuLabel>}
          <MenuItem icon="arrowRight" onSelect={() => { close(); openTask(task.id); }}>
            Open
          </MenuItem>
          <MenuItem icon="check" onSelect={() => { close(); completeTask(task.id); }}>
            {task.type === 'perpetual' ? 'Log Completion' : task.status === 'done' ? 'Reopen' : 'Complete'}
          </MenuItem>
          <MenuSeparator />
          <MenuLabel>Move to</MenuLabel>
          {STATUSES.map((s) => (
            <MenuItem key={s} checked={task.status === s} onSelect={() => { close(); setStatus(task.id, s); }}>
              {STATUS_LABEL[s]}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuLabel>Priority</MenuLabel>
          {PRIORITIES.map((p) => (
            <MenuItem key={p} checked={task.priority === p} onSelect={() => { close(); updateTask(task.id, { priority: p }, `Set priority to ${PRIORITY_LABEL[p]}`); }}>
              {PRIORITY_LABEL[p]}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuLabel>Reschedule</MenuLabel>
          <MenuItem icon="calendar" onSelect={() => { close(); rescheduleTo([task.id], today, 'Moved to today'); }}>Today</MenuItem>
          <MenuItem icon="calendar" onSelect={() => { close(); rescheduleTo([task.id], addDays(today, 1).getTime(), 'Moved to tomorrow'); }}>Tomorrow</MenuItem>
          <MenuItem icon="calendar" onSelect={() => { close(); rescheduleTo([task.id], addDays(today, 7).getTime(), 'Moved to next week'); }}>Next Week</MenuItem>
          <MenuSeparator />
          <MenuItem icon="trash" danger onSelect={() => { close(); deleteTasks([task.id]); }}>
            Move to Trash
          </MenuItem>
        </>
      )}
    </Popover>
  );
}

/** Compact row: title, priority, due, category and assignee always visible. */
export function TaskRow({
  task,
  selected,
  onSelectChange,
  showSelect = false,
}: {
  task: Task;
  selected?: boolean;
  onSelectChange?: (v: boolean) => void;
  showSelect?: boolean;
}) {
  const cat = task.categoryId ? categoriesById.value.get(task.categoryId) : null;
  const member = membersById.value.get(task.assigneeId);
  const blocked = blockers(task, tasksById.value).length > 0;
  const done = task.status === 'done';
  // The row adapts to its own width (container query), so it also fits narrow dashboard cards.
  return (
    <li class={`@container border-b border-divider transition-colors last:border-b-0 hover:bg-hover/50 ${selected ? 'bg-accent-soft hover:bg-accent-soft' : ''}`}>
      <div class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-3 @md:px-5 @3xl:grid-cols-[auto_minmax(0,1fr)_96px_160px_130px_28px_32px]">
        <div class="flex items-center gap-3">
          {showSelect && (
            <input
              type="checkbox"
              class="size-4 accent-[var(--brand)]"
              checked={selected}
              aria-label={`Select “${task.title}”`}
              onChange={(e) => onSelectChange?.(e.currentTarget.checked)}
            />
          )}
          <CompleteToggle task={task} blocked={blocked} onToggle={() => completeTask(task.id)} />
        </div>
        <div class="min-w-0">
          <button
            type="button"
            class={`block max-w-full truncate text-left text-[15px] font-medium hover:text-accent ${done ? 'text-mute line-through' : ''}`}
            onClick={() => openTask(task.id)}
          >
            {task.title}
          </button>
          <div class="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span class="font-mono text-[11px] text-mute">TM-{task.seq}</span>
            <TaskFlags task={task} />
            {/* Compact meta when the row is narrow */}
            <span class="contents @3xl:hidden">
              <PriorityBadge priority={task.priority} />
              <DueLabel task={task} />
              <CategoryTag category={cat} />
              <span class="inline-flex items-center gap-1 text-xs text-secondary">
                <Avatar member={member} size={16} />
                {member?.name.split(' ')[0] ?? 'Unassigned'}
              </span>
            </span>
          </div>
        </div>
        <span class="hidden @3xl:block">
          <PriorityBadge priority={task.priority} />
        </span>
        <span class="hidden @3xl:block">
          <DueLabel task={task} />
        </span>
        <span class="hidden min-w-0 @3xl:block">
          <CategoryTag category={cat} />
        </span>
        <span class="hidden @3xl:block">
          <Avatar member={member} />
          <span class="sr-only">Assigned to {member?.name}</span>
        </span>
        <div class="justify-self-end">
          <TaskMenu task={task} />
        </div>
      </div>
    </li>
  );
}

/** Card used on the Kanban board. */
export function TaskCard({ task, dragging }: { task: Task; dragging?: boolean }) {
  const cat = task.categoryId ? categoriesById.value.get(task.categoryId) : null;
  const member = membersById.value.get(task.assigneeId);
  const blocked = blockers(task, tasksById.value).length > 0;
  const prog = progress(task);
  return (
    <div class={`group rounded-[14px] border border-divider bg-elevated p-3.5 transition-[box-shadow,opacity,border-color] hover:border-accent/40 hover:shadow-float ${dragging ? 'opacity-40' : ''}`}>
      <div class="flex items-start gap-2.5">
        <span class="mt-0.5">
          <CompleteToggle task={task} blocked={blocked} onToggle={() => completeTask(task.id)} />
        </span>
        <button
          type="button"
          class={`min-w-0 flex-1 text-left text-sm font-medium leading-snug break-words hover:underline hover:underline-offset-2 ${task.status === 'done' ? 'text-mute line-through' : ''}`}
          onClick={() => openTask(task.id)}
        >
          {task.title}
        </button>
        <div class="-mt-1 -mr-1">
          <TaskMenu task={task} />
        </div>
      </div>
      {prog.total > 0 && (
        <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
          <div class="h-full rounded-full bg-brand" style={{ width: `${prog.percent}%` }} />
        </div>
      )}
      <div class="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <PriorityBadge priority={task.priority} />
        <DueLabel task={task} />
        <TaskFlags task={task} />
      </div>
      <div class="mt-2.5 flex items-center justify-between gap-2 border-t border-divider pt-2">
        <CategoryTag category={cat} />
        <span class="inline-flex min-w-0 items-center gap-1.5 text-xs text-secondary">
          <span class="truncate">{member?.name.split(' ')[0] ?? 'Unassigned'}</span>
          <Avatar member={member} size={20} />
        </span>
      </div>
    </div>
  );
}
