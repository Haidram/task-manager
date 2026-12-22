import { CalendarEntry, EntryMark, Warning } from '../components/CalendarEntry';
import { TaskMenu } from '../components/TaskItems';
import { eventTimeRange, ProviderLink, useCalendarSources } from '../components/CalendarSources';
import { eventSource } from '../../lib/calendar';
import { useEffect, useState } from 'preact/hooks';
import { TimeGrid, type TimeGridProps } from '../components/TimeGrid';
import { type AgendaItem, agendaSummary, agendaTitle, dayAgenda, durationLabel } from '../lib/agenda';
import {
  DAY,
  addDays,
  addMonths,
  dateKey,
  formatDate,
  formatDateLong,
  formatMonthYear,
  formatTime,
  formatTimeShort,
  formatWeekday,
  formatWeekRange,
  fromDateKey,
  isSameDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from '../lib/dates';
import { accounts } from '../lib/inbox';
import { commit, state, truncate } from '../lib/store';
import { isDone, sortTasks } from '../lib/tasks';
import { movePatch, resizePatch, schedulePatch, taskSpan } from '../lib/time-grid';
import type { Task } from '../lib/types';
import { getParam, newTask, setParams } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, categoryColorVar, Dialog, IconButton, Popover, Segmented, useMedia } from '../ui/primitives';
import { MobileCalendar } from './CalendarMobile';
import { calendarColor, calendarLabel, categoryOf, eventOf, eventTimeline, openCalendarItem, providerName } from '../lib/calendar-view';

type View = 'day' | 'week' | 'month';

const slot = (t: number) => `${formatWeekday(t)} ${formatTime(t)}`;

/** Apply a time-grid change as one undoable commit; the Undo toast rolls it back. */
function patchTask(task: Task, label: string, patch: Partial<Task>) {
  if (eventOf(task)) return;
  commit(label, (d) => {
    const t = d.tasks.find((x) => x.id === task.id);
    if (t) Object.assign(t, patch, { updatedAt: Date.now() });
  });
}

/** Drop a task on the grid at `start`: undated tasks become a time block, dated ones keep their length and timing mode. */
function placeOnGrid(task: Task, start: number) {
  const fresh = state.value.tasks.find((t) => t.id === task.id) ?? task;
  if (fresh.startAt == null && fresh.dueAt == null)
    patchTask(fresh, `Scheduled “${truncate(fresh.title)}” for ${slot(start)}`, schedulePatch(fresh, start));
  else patchTask(fresh, `Moved “${truncate(fresh.title)}” to ${slot(start)}`, movePatch(fresh, start));
}

function resizeOnGrid(task: Task, end: number) {
  const fresh = state.value.tasks.find((t) => t.id === task.id) ?? task;
  const span = taskSpan(fresh);
  patchTask(fresh, `“${truncate(fresh.title)}” now ends at ${formatTime(span ? Math.max(end, span.start) : end)}`, resizePatch(fresh, end));
}

function moveTaskTo(task: Task, when: number, allDay: boolean) {
  if (eventOf(task)) return;
  commit(`Scheduled “${truncate(task.title)}”`, (d) => {
    const t = d.tasks.find((x) => x.id === task.id);
    if (!t) return;
    if (allDay) {
      const day = startOfDay(when).getTime();
      t.allDay = true;
      t.startAt = null;
      t.dueAt = day;
    } else if (t.startAt != null) {
      const shift = when - t.startAt;
      t.startAt = when;
      if (t.dueAt != null) t.dueAt += shift;
      t.allDay = false;
    } else {
      t.dueAt = when;
      t.allDay = false;
    }
    t.updatedAt = Date.now();
  });
}

/** Move to another day, keeping the time of day. */
function moveToDay(task: Task, day: number) {
  const anchor = task.startAt ?? task.dueAt;
  if (anchor == null || task.allDay) return moveTaskTo(task, day, true);
  const a = new Date(anchor);
  const target = new Date(day);
  target.setHours(a.getHours(), a.getMinutes(), 0, 0);
  moveTaskTo(task, target.getTime(), false);
}

/** Phones get the compact Day/Week/Month layout (frames 07–09); tablet and desktop keep the time grid. */
export function Calendar() {
  return useMedia('(max-width: 767px)') ? <MobileCalendar /> : <DesktopCalendar />;
}

function DesktopCalendar() {
  const s = state.value;
  const initialView = (getParam('view') as View) || 'month';
  const [view, setViewState] = useState<View>(['day', 'week', 'month'].includes(initialView) ? initialView : 'month');
  const [cursor, setCursorState] = useState<number>(() => {
    const p = getParam('date');
    return p ? fromDateKey(p).getTime() : startOfDay(Date.now()).getTime();
  });
  const [dragId, setDragId] = useState<string | null>(null);
  const [unscheduledOpen, setUnscheduledOpen] = useState(false);

  const [pickedDay, setPickedDay] = useState<number | null>(null);

  useEffect(() => {
    if (!unscheduledOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUnscheduledOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [unscheduledOpen]);

  const threeDay = !useMedia('(min-width: 1100px)');
  const shown = view;

  const setView = (v: View) => {
    setViewState(v);
    setParams({ view: v });
  };
  const setCursor = (t: number) => {
    setCursorState(t);
    setParams({ date: dateKey(t) });
  };
  const step = (dir: 1 | -1) => {
    if (shown === 'day') setCursor(addDays(cursor, dir).getTime());
    else if (shown === 'week') setCursor(addDays(cursor, 7 * dir).getTime());
    else setCursor(addMonths(startOfMonth(cursor), dir).getTime());
  };

  const calendar = useCalendarSources(cursor, shown, s.settings.weekStart);
  const tasks = calendar.tasks;
  const scheduled = tasks.filter((t) => t.startAt != null || t.dueAt != null);
  const unscheduled = sortTasks(
    tasks.filter((t) => t.dueAt == null && t.startAt == null && !isDone(t)),
    'priority',
  );
  const dragTask = dragId ? tasks.find((t) => t.id === dragId) : undefined;

  const weekStart = startOfWeek(cursor, s.settings.weekStart);
  const title =
    shown === 'month'
      ? formatMonthYear(cursor)
      : shown === 'day'
        ? `${formatDateLong(cursor)}, ${new Date(cursor).getFullYear()}`
        : formatWeekRange(weekStart.getTime(), addDays(weekStart, 6).getTime());

  const dnd = { dragId, setDragId, dragTask };
  const gridProps: GridProps = {
    tasks: scheduled,
    external: dnd,
    onPickDay: setPickedDay,
    onOpen: openCalendarItem,
    onMove: placeOnGrid,
    onResize: resizeOnGrid,
    onMoveAllDay: (t, day) => moveTaskTo(t, day, true),
    onCreate: (startAt, dueAt) => newTask({ startAt, dueAt, allDay: false }),
    onDropExternal: placeOnGrid,
    renderAllDay: (t) => <Chip task={t} dnd={dnd} />,
  };

  return (
    <div>
      <div class="mb-2.5 flex flex-wrap items-center gap-2">
        <h1 class="mr-1.5 text-[24px] leading-tight font-bold tracking-[-0.025em] tabular-nums" aria-live="polite">
          {title}
        </h1>
        <div class="flex items-center gap-1">
          <IconButton icon="chevronLeft" size="sm" label={`Previous ${shown}`} class="size-9 rounded-[9px] border border-divider bg-elevated" onClick={() => step(-1)} />
          <IconButton icon="chevronRight" size="sm" label={`Next ${shown}`} class="size-9 rounded-[9px] border border-divider bg-elevated" onClick={() => step(1)} />
        </div>
        <Button
          size="sm"
          class="h-9 rounded-[9px] px-4 font-semibold"
          onClick={() => {
            const now = startOfDay(Date.now()).getTime();
            setCursor(now);
            setPickedDay(null);
          }}
        >
          Today
        </Button>
        <div class="ml-auto flex items-center gap-2">
          <Button size="sm" class="h-9 rounded-[9px] px-4 text-[13px] font-semibold" onClick={() => setUnscheduledOpen(true)}>
            Unscheduled {unscheduled.length}
          </Button>
          <Segmented
            label="Calendar view"
            value={shown}
            onChange={setView}
            className="h-9 rounded-[9px] p-[3px]"
            optionClassName="h-[28px] w-14 justify-center px-0 text-[13px] font-semibold"
            options={[
              { value: 'day', label: 'Day' },
              { value: 'week', label: 'Week' },
              { value: 'month', label: 'Month' },
            ]}
          />
        </div>
      </div>

      {calendar.controls}
      {shown === 'month' ? (
        <MonthGrid
          cursor={cursor}
          tasks={scheduled}
          weekStart={s.settings.weekStart}
          dnd={dnd}
          pickedDay={pickedDay}
          onPickDay={(d) => setPickedDay(d)}
        />
      ) : shown === 'day' ? (
        <DayLayout
          day={startOfDay(cursor).getTime()}
          tasks={scheduled}
          grid={gridProps}
          stacked={threeDay}
          onSchedule={(day) => (unscheduled.length ? setUnscheduledOpen(true) : newTask({ dueAt: day, allDay: true }))}
        />
      ) : (
        <div class="w-full">
          <TimeGrid
            {...gridProps}
            heightClass="h-[max(508px,calc(100dvh-218px))]"
            days={Array.from({ length: 7 }, (_, i) => addDays(weekStart, i).getTime())}
            visibleDays={threeDay ? 3 : undefined}
          />
        </div>
      )}
      {shown !== 'month' && <p class="mt-2 text-xs text-secondary">Drag a task to reschedule it or select an empty slot to add a task.</p>}

      {pickedDay != null && (
        <DateDrawer
          day={pickedDay}
          items={scheduled.filter((t) => isSameDay(t.startAt ?? t.dueAt ?? 0, pickedDay))}
          close={() => setPickedDay(null)}
        />
      )}
      {/* While a task is dragged out of the drawer, the backdrop lets the drop through to the calendar. */}
      {unscheduledOpen && (
        <div class={`fixed inset-0 z-40 flex justify-end transition-colors ${dragId ? 'pointer-events-none bg-transparent' : 'bg-black/40'}`}>
          <button
            type="button"
            aria-label="Close unscheduled tasks"
            class="absolute inset-0 size-full cursor-default"
            onClick={() => setUnscheduledOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="unscheduled-title"
            class="pointer-events-auto relative flex h-full w-full max-w-[380px] flex-col border-l border-divider bg-panel shadow-float"
            onDragOver={(e) => {
              if (dragTask && (dragTask.dueAt != null || dragTask.startAt != null)) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (!dragTask) return;
              commit(`Unscheduled “${truncate(dragTask.title)}”`, (d) => {
                const t = d.tasks.find((x) => x.id === dragTask.id);
                if (t) Object.assign(t, { dueAt: null, startAt: null, allDay: false, recurrence: null, updatedAt: Date.now() });
              });
              setDragId(null);
            }}
          >
            <div class="flex items-center justify-between border-b border-divider px-5 py-4">
              <h2 id="unscheduled-title" class="text-lg font-semibold">
                Unscheduled <span class="text-secondary tabular-nums">{unscheduled.length}</span>
              </h2>
              <IconButton icon="x" label="Close unscheduled tasks" onClick={() => setUnscheduledOpen(false)} />
            </div>
            {unscheduled.length === 0 ? (
              <p class="px-5 py-8 text-center text-sm text-mute">Every open task has a date.</p>
            ) : (
              <ul class="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
                {unscheduled.map((t) => (
                  <li key={t.id}>
                    <Chip task={t} dnd={dnd} />
                  </li>
                ))}
              </ul>
            )}
            <p class="border-t border-divider px-5 py-3 text-xs text-secondary">Drag a task onto the calendar to schedule it.</p>
          </div>
        </div>
      )}
    </div>
  );
}

type GridProps = Omit<TimeGridProps, 'days'>;

/* ---------------- Day ---------------- */

/**
 * The day's grid beside its agenda in one card. Below 1100px the agenda moves under the grid.
 */
function DayLayout({
  day,
  tasks,
  grid,
  stacked,
  onSchedule,
}: {
  day: number;
  tasks: Task[];
  grid: GridProps;
  stacked: boolean;
  onSchedule: (day: number) => void;
}) {
  const [highlight, setHighlight] = useState<{ id: string; seq: number } | null>(null);

  const items = dayAgenda(tasks, day);
  const show = (id: string) => {
    setHighlight((h) => ({ id, seq: (h?.seq ?? 0) + 1 }));
  };
  return (
    <div class="w-full">
      <div
        class={`flex overflow-hidden rounded-[16px] border border-divider bg-elevated ${stacked ? 'flex-col' : 'h-[max(508px,calc(100dvh-218px))] flex-row'}`}
      >
        <div class="min-w-0 flex-1">
          <div id="day-grid" class={stacked ? '' : 'h-full'}>
            <TimeGrid
              {...grid}
              days={[day]}
              framed={false}
              height={stacked ? 508 : undefined}
              heightClass={stacked ? undefined : 'h-full'}
              highlight={highlight}
            />
          </div>
        </div>
        <DayAgenda
          day={day}
          items={items}
          onShow={show}
          onSchedule={() => onSchedule(day)}
          class={stacked ? 'border-t border-divider' : 'w-[302px] shrink-0 border-l border-divider'}
        />
      </div>
    </div>
  );
}

function DayAgenda({
  day,
  items,
  onShow,
  onSchedule,
  class: cls,
}: {
  day: number;
  items: AgendaItem[];
  onShow: (id: string) => void;
  onSchedule: () => void;
  class: string;
}) {
  const schedule = (
    <Button icon="plus" class="mt-4 h-[42px] w-full shrink-0" onClick={onSchedule}>
      Schedule task
    </Button>
  );
  return (
    <section aria-labelledby="agenda-title" class={`flex min-h-0 flex-col p-[21px] ${cls}`}>
      <h3 id="agenda-title" class="text-lg leading-6 font-semibold">
        {agendaTitle(day)}
      </h3>
      {items.length === 0 ? (
        <div class="flex flex-1 flex-col justify-center py-6 text-center">
          <p class="text-[15px] font-semibold">Nothing scheduled</p>
          <p class="mt-1 text-[13px] text-secondary">Select a time on the grid or schedule a task.</p>
        </div>
      ) : (
        <>
          <p class="mt-1 text-[13px] text-secondary">{agendaSummary(items)}</p>
          <ul class="-mx-1 mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto px-1">
            {items.map(({ task, start, minutes }) => (
              <li key={task.id}>
                <CalendarEntry
                  task={task}
                  duration={durationLabel(minutes)}
                  hint={`${task.title}, ${formatTime(start)}, ${durationLabel(minutes)}. Show on the grid`}
                  onOpen={() => onShow(task.id)}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      {schedule}
    </section>
  );
}

interface Dnd {
  dragId: string | null;
  setDragId: (id: string | null) => void;
  dragTask: Task | undefined;
}

function Chip({ task, dnd, compact = false }: { task: Task; dnd: Dnd; compact?: boolean }) {
  return <CalendarEntry task={task} compact={compact} drag={dnd.setDragId} />;
}

function MonthGrid({
  cursor,
  tasks,
  weekStart,
  dnd,
  pickedDay,
  onPickDay,
}: {
  cursor: number;
  tasks: Task[];
  weekStart: 0 | 1;
  dnd: Dnd;
  pickedDay: number | null;
  onPickDay: (d: number | null) => void;
}) {
  const first = startOfMonth(cursor);
  const gridStart = startOfWeek(first, weekStart);
  const weeks = Math.ceil(
    (Math.round((first.getTime() - gridStart.getTime()) / DAY) + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7,
  );
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i).getTime());
  const [overDay, setOverDay] = useState<string | null>(null);
  const byDay = new Map<string, Task[]>();
  for (const t of tasks) {
    const a = t.startAt ?? t.dueAt;
    if (a == null) continue;
    const k = dateKey(a);
    const list = byDay.get(k);
    if (list) list.push(t);
    else byDay.set(k, [t]);
  }
  const today = Date.now();

  const chipLimit = useMedia(`(min-height: ${weeks * 108 + 206}px)`) ? 2 : 1;

  return (
    <div class="w-full">
      <div class="overflow-hidden rounded-[16px] border border-divider bg-elevated">
        <div class="grid h-9 grid-cols-7 border-b border-divider bg-panel">
          {days.slice(0, 7).map((d) => (
            <div key={d} class="flex items-center px-3 text-[13px] font-medium text-secondary">
              <span>{formatWeekday(d)}</span>
            </div>
          ))}
        </div>
        <div
          class="grid grid-cols-7"
          style={{
            gridTemplateRows: `repeat(${weeks}, minmax(0, 1fr))`,
            height: `max(${weeks * (chipLimit === 2 ? 108 : 80)}px, calc(100dvh - 208px))`,
          }}
        >
          {days.map((d) => {
            const k = dateKey(d);
            const list = sortTasks(byDay.get(k) ?? [], 'due');
            const inMonth = new Date(d).getMonth() === first.getMonth();
            const isToday = isSameDay(d, today);
            const isWeekend = [0, 6].includes(new Date(d).getDay());
            const overflow = list.length - chipLimit;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: drop zone and quick add for pointer users; keyboard users use the visible add button.
              // biome-ignore lint/a11y/useKeyWithClickEvents: see above.
              <div
                key={k}
                class={`group relative min-h-0 overflow-hidden border-r border-b border-divider px-1.5 pt-1.5 pb-1 transition-colors [&:nth-child(7n)]:border-r-0 ${
                  isToday
                    ? 'bg-accent-soft/55 ring-1 ring-inset ring-accent'
                    : !inMonth
                      ? 'bg-panel/80'
                      : isWeekend
                        ? 'bg-hover/35'
                        : ''
                } ${overDay === k ? 'bg-accent-soft' : ''} ${pickedDay != null && isSameDay(d, pickedDay) && !isToday ? 'ring-1 ring-inset ring-accent/60' : ''}`}
                onDragOver={(e) => {
                  if (!dnd.dragId) return;
                  e.preventDefault();
                  if (overDay !== k) setOverDay(k);
                }}
                onDragLeave={() => setOverDay((o) => (o === k ? null : o))}
                onClick={(e) => {
                  if (!(e.target as Element).closest('button,input')) onPickDay(d);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dnd.dragTask) moveToDay(dnd.dragTask, d);
                  dnd.setDragId(null);
                  setOverDay(null);
                }}
              >
                <div class="mb-1 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onPickDay(d)}
                    aria-label={`Open ${formatDateLong(d)}`}
                    class={`inline-flex h-[22px] min-w-[24px] items-center justify-center rounded-[6px] px-1.5 text-[12.5px] font-semibold tabular-nums transition-colors ${
                      isToday
                        ? 'bg-accent text-on-inverse hover:opacity-90'
                        : inMonth
                          ? 'text-ink hover:bg-hover'
                          : 'text-mute opacity-55 hover:bg-hover hover:opacity-90'
                    }`}
                  >
                    {new Date(d).getDate()}
                  </button>
                  {isToday && <span class="text-[11px] font-semibold text-accent">Today</span>}
                  <div class="ml-auto flex items-center gap-1">
                    {overflow > 0 && (
                      <button
                        type="button"
                        data-more-trigger={k}
                        class="rounded px-1 text-[11px] leading-4 font-semibold text-accent transition-colors hover:bg-accent-soft hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPickDay(d);
                        }}
                      >
                        +{overflow} more
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Add task on ${formatDateLong(d)}`}
                      class="inline-flex size-5 items-center justify-center rounded-sm text-mute opacity-0 transition-opacity group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100"
                      onClick={() => newTask({ dueAt: d, allDay: true })}
                    >
                      <Icon name="plus" size={12} />
                    </button>
                  </div>
                </div>
                <ul class="space-y-1">
                  {list.slice(0, chipLimit).map((t) => (
                    <li key={t.id}>
                      <Chip task={t} dnd={dnd} compact />
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DateDrawer({ day, items, close }: { day: number; items: Task[]; close: () => void }) {
  const [filter, setFilter] = useState('*');
  const events = items.filter((t) => eventOf(t)).sort((a, b) => (a.startAt ?? 0) - (b.startAt ?? 0));
  const tasks = sortTasks(
    items.filter((t) => !eventOf(t) && (filter === '*' || (categoryOf(t)?.id ?? '') === filter)),
    'due',
  );
  const options = [
    { id: '*', name: 'All categories', color: '' },
    ...state.value.categories.map((c) => ({ id: c.id, name: c.name, color: categoryColorVar(c) })),
    { id: '', name: 'Uncategorised', color: 'var(--mute)' },
  ];
  const activeOption = options.find((o) => o.id === filter) ?? options[0];
  const accountMap = new Map(accounts.value.map((a) => [a.id, a]));
  const subtitle = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} · ${events.length} ${events.length === 1 ? 'event' : 'events'}`;
  return (
    <Dialog
      open
      title={formatDateLong(day)}
      onClose={close}
      className="cal-drawer"
      footer={
        <Button variant="primary" icon="plus" class="h-11 w-full justify-center rounded-[12px] text-sm font-semibold" onClick={() => newTask({ dueAt: day, allDay: true })}>
          Add task for {formatDate(day)}
        </Button>
      }
    >
      <div class="space-y-5 px-5 pt-5 pb-4">
        {/* Custom seamless header matching Category-Detail.png & Calendar-Agenda.png */}
        <header class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h2 class="text-[22px] leading-tight font-bold tracking-[-0.02em] text-ink">{formatDateLong(day)}</h2>
            <p class="mt-1 text-sm text-secondary tabular-nums">{subtitle}</p>
          </div>
          <IconButton icon="x" size="sm" label="Close" onClick={close} class="-mt-0.5 -mr-1.5 shrink-0" />
        </header>

        {/* External events as tinted cards right below the header */}
        {events.length > 0 && (
          <section aria-label="External calendar events" class="space-y-3">
            {events.map((task) => {
              const event = eventOf(task);
              if (!event) return null;
              const linked = state.value.tasks.find((t) => t.source === eventSource(event));
              const account = accountMap.get(event.accountId);
              const range = eventTimeRange(event);
              const color = calendarColor(task);
              const metaParts = [range, event.location].filter(Boolean);
              return (
                <article key={task.id} class="cal-detail-event space-y-3" style={{ '--entry': color }}>
                  <div class="space-y-1.5">
                    <div class="flex items-center gap-2 text-[13px] font-semibold">
                      <span data-entry-icon="" style={{ color }} class="inline-flex shrink-0" aria-hidden="true">
                        <Icon name="calendar" size={16} />
                      </span>
                      <span class="cal-entry-label min-w-0 flex-1 truncate">
                        {providerName(event.provider)} · {event.label || event.calendarId}
                        <span class="font-normal opacity-80"> · Read-only</span>
                      </span>
                    </div>
                    <button
                      type="button"
                      class="block w-full text-left text-[17px] leading-snug font-bold text-ink [overflow-wrap:anywhere] hover:underline"
                      onClick={() => openCalendarItem(task)}
                    >
                      {task.title}
                    </button>
                    {metaParts.length > 0 && (
                      <p class="text-[13px] text-secondary tabular-nums [overflow-wrap:anywhere]">{metaParts.join(' · ')}</p>
                    )}
                    {account && <p class="text-xs text-secondary/80 [overflow-wrap:anywhere]">{account.email}</p>}
                    {task.description && (
                      <p class="pt-1 text-sm leading-relaxed whitespace-pre-wrap text-secondary [overflow-wrap:anywhere]">{task.description}</p>
                    )}
                  </div>
                  <div class="flex flex-wrap items-center gap-2.5">
                    <ProviderLink event={event} />
                    <Button
                      variant={linked ? 'secondary' : 'primary'}
                      class="h-10 flex-1 justify-center rounded-[10px] px-4 text-[13px] font-semibold"
                      onClick={() => {
                        if (linked) openCalendarItem(linked);
                        else newTask({ title: event.title, description: event.description, ...eventTimeline(event), source: eventSource(event) });
                      }}
                    >
                      {linked ? 'Linked task' : 'Create task'}
                    </Button>
                  </div>
                </article>
              );
            })}
          </section>
        )}

        {/* Tasks section with inline mint "All categories ⌄" filter */}
        <section aria-label="Tasks" class="space-y-3">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-[17px] font-bold tracking-[-0.01em] text-ink">Tasks</h3>
            <Popover
              label="Filter tasks"
              width={230}
              panelClass="cal-panel cal-menu"
              trigger={(props) => (
                <button
                  type="button"
                  class="inline-flex min-h-8 items-center gap-1 rounded-[8px] px-2 text-[13px] font-semibold text-accent transition-colors hover:bg-accent-soft"
                  {...props}
                >
                  <span class="max-w-[160px] truncate">{activeOption?.name}</span>
                  <Icon name="chevronDown" size={14} />
                </button>
              )}
            >
              {(dismiss) =>
                options.map((o) => (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={filter === o.id}
                    class="flex min-h-9 w-full shrink-0 items-center gap-2.5 rounded-[8px] px-2.5 text-left text-sm transition-colors hover:bg-hover aria-checked:bg-accent-soft aria-checked:text-accent"
                    key={o.id}
                    onClick={() => {
                      setFilter(o.id);
                      dismiss();
                    }}
                  >
                    {o.color ? (
                      <span class="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: o.color }} aria-hidden="true" />
                    ) : (
                      <span class="size-2.5 shrink-0" aria-hidden="true" />
                    )}
                    <span class="min-w-0 flex-1 truncate">{o.name}</span>
                    {filter === o.id && <Icon name="check" size={14} class="text-accent" />}
                  </button>
                ))
              }
            </Popover>
          </div>

          {tasks.length === 0 ? (
            <div class="rounded-[12px] border border-dashed border-divider px-4 py-7 text-center">
              <p class="text-sm font-medium text-ink">{events.length ? 'No tasks for this filter' : 'Nothing scheduled'}</p>
              <p class="mt-1 text-xs text-secondary">
                {filter === '*' ? 'Add a task for this date using the button below.' : 'Choose another category to see hidden tasks.'}
              </p>
            </div>
          ) : (
            <div class="space-y-2.5">
              {tasks.map((task) => {
                const done = isDone(task);
                const at = task.dueAt ?? task.startAt;
                const time = task.allDay ? 'All day' : at == null ? '' : formatTimeShort(at);
                const catName = calendarLabel(task);
                const color = calendarColor(task);
                return (
                  <article key={task.id} data-done={done ? '' : undefined} class="cal-detail-task" style={{ '--entry': color }}>
                    <div class="flex items-center gap-3">
                      <EntryMark task={task} />
                      <button
                        type="button"
                        class="min-w-0 flex-1 text-left"
                        onClick={() => openCalendarItem(task)}
                      >
                        <span class={`block text-[15px] leading-snug font-semibold text-ink [overflow-wrap:anywhere] ${done ? 'line-through' : ''}`}>
                          <Warning task={task} />
                          {task.title}
                        </span>
                        <span class="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13px]">
                          <span class="cal-entry-label font-semibold [overflow-wrap:anywhere]">{catName}</span>
                          {time && <span class="text-secondary tabular-nums">{time}</span>}
                        </span>
                      </button>
                      <div class="-mr-1 shrink-0">
                        <TaskMenu calendar task={task} />
                      </div>
                    </div>
                    {task.description && (
                      <p class="mt-2 text-[13px] leading-relaxed whitespace-pre-wrap text-secondary [overflow-wrap:anywhere] sm:pl-[30px]">
                        {task.description}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}
