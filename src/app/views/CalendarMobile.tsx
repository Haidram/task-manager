import { EntryMark, Warning } from '../components/CalendarEntry';
import { MonthDays, WeekDays } from '../components/MobileDates';
import { eventTimeRange, ProviderLink, useCalendarSources } from '../components/CalendarSources';
import { eventSource } from '../../lib/calendar';
import { calendarColor, calendarLabel, categoryOf, eventOf, eventTimeline, openCalendarItem, providerName } from '../lib/calendar-view';
import { useRef, useState } from 'preact/hooks';
import { MobileActionBar } from '../components/MobileChrome';
import { TaskMenu } from '../components/TaskItems';
import { type AgendaItem, dayAgenda, daySummary, durationShort, findFreeSlot } from '../lib/agenda';
import {
  HOUR,
  addDays,
  addMonths,
  dateKey,
  formatDate,
  formatDateLong,
  formatDayShort,
  formatMonthYear,
  formatTimeShort,
  formatWeekRangeShort,
  fromDateKey,
  isSameDay,
  startOfDay,
  startOfWeek,
} from '../lib/dates';
import { useBackDismiss, useSwipeToDismiss } from '../lib/mobile';
import { commit, state, truncate } from '../lib/store';
import { isDone, sortTasks } from '../lib/tasks';
import { WORK_START_HOUR } from '../lib/time-grid';
import type { Task } from '../lib/types';
import { getParam, newTask, openQuickAdd, openTask, setParams } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { categoryColorVar, Dialog, IconButton, Popover, Segmented } from '../ui/primitives';

type View = 'day' | 'week' | 'month';

/** End of the working day used for free slots: the same 6 PM the day planner uses. */
const WORK_END_HOUR = 18;

/** One row of the selected day's agenda: a timed block, or an all-day task (no duration). */
interface Entry {
  task: Task;
  start: number;
  minutes: number | null;
}

function readView(): View {
  const v = getParam('view');
  return v === 'day' || v === 'week' || v === 'month' ? v : 'month';
}

function readDay(): number {
  const p = getParam('date');
  const d = p ? fromDateKey(p) : null;
  return d && !Number.isNaN(d.getTime()) ? d.getTime() : startOfDay(Date.now()).getTime();
}

const anchor = (t: Task) => t.startAt ?? t.dueAt;

/** All-day tasks first, then timed blocks in time order. */
function dayEntries(scheduled: readonly Task[], day: number, timed: readonly AgendaItem[]): Entry[] {
  const allDay = sortTasks(
    scheduled.filter((t) => t.allDay && t.dueAt != null && isSameDay(t.dueAt, day)),
    'priority',
  ).map((task) => ({ task, start: startOfDay(day).getTime(), minutes: null }));
  return [...allDay, ...timed.map((i) => ({ task: i.task, start: i.start, minutes: i.minutes }))];
}

/** External events first (preserving order within group), then internal tasks. */
function orderMonthEntries(entries: readonly Entry[]): Entry[] {
  const events: Entry[] = [];
  const tasks: Entry[] = [];
  for (const e of entries) {
    if (eventOf(e.task)) events.push(e);
    else tasks.push(e);
  }
  return [...events, ...tasks];
}

/** Index a scheduled task or event into every local calendar day it touches (keeps dots matching agenda counts). */
function indexTaskDays(map: Map<string, Task[]>, task: Task) {
  const push = (d: number) => {
    const k = dateKey(d);
    const list = map.get(k);
    if (list) list.push(task);
    else map.set(k, [task]);
  };
  if (task.allDay || task.startAt == null || task.dueAt == null || task.dueAt <= task.startAt) {
    const a = anchor(task);
    if (a != null) push(a);
    return;
  }
  const first = startOfDay(task.startAt).getTime();
  const last = startOfDay(task.dueAt - 1).getTime();
  for (let d = first; d <= last; d = addDays(d, 1).getTime()) push(d);
}

/** Human-readable accessible day label with full date and exact task/event breakdown. */
function describeCalendarDay(d: number, items: readonly Task[], today: boolean): string {
  let eventCount = 0;
  let taskCount = 0;
  for (const t of items) {
    if (eventOf(t)) eventCount++;
    else taskCount++;
  }
  const parts: string[] = [formatDateLong(d)];
  if (today) parts.push('today');
  if (taskCount === 0 && eventCount === 0) {
    parts.push('0 items');
  } else {
    if (taskCount > 0) parts.push(`${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`);
    if (eventCount > 0) parts.push(`${eventCount} ${eventCount === 1 ? 'event' : 'events'}`);
  }
  return parts.join(', ');
}

/** "10:00" + "AM", split the way the reference shows it. 24-hour locales get one line. */
function timeParts(t: number): [string, string] {
  const parts = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).formatToParts(t);
  const period = parts.find((p) => p.type === 'dayPeriod')?.value ?? '';
  const clock = parts
    .filter((p) => p.type !== 'dayPeriod')
    .map((p) => p.value)
    .join('')
    .trim();
  return [clock, period];
}

function externalSubtitle(task: Task): string {
  const ev = eventOf(task);
  if (!ev) return calendarLabel(task);
  return `${providerName(ev.provider)} · ${ev.label || ev.calendarId}`;
}

/** Calendar on phones: Day, Week and Month share the toolbar, the selected date and the action row. */
export function MobileCalendar() {
  const s = state.value;
  const [view, setViewState] = useState<View>(readView);
  const [day, setDayState] = useState<number>(readDay);
  const [unscheduledOpen, setUnscheduledOpen] = useState(false);
  const [agendaOpen, setAgendaOpen] = useState(false);
  // The action row unmounts while a sheet is open, so focus goes back to the Unscheduled button when it mounts again.
  const refocus = useRef(false);
  const unscheduledButton = useRef<HTMLButtonElement | null>(null);
  const unscheduledRef = (el: HTMLButtonElement | null) => {
    unscheduledButton.current = el;
    if (el && refocus.current) {
      el.focus();
      if (document.activeElement === el) refocus.current = false;
    }
  };
  const returnToUnscheduled = () => {
    if (!refocus.current || !unscheduledButton.current) return null;
    refocus.current = false;
    return unscheduledButton.current;
  };
  const closeUnscheduled = () => {
    refocus.current = view !== 'day';
    setUnscheduledOpen(false);
  };

  const setView = (v: View) => {
    setViewState(v);
    setParams({ view: v });
  };
  const setDay = (t: number) => {
    const d = startOfDay(t).getTime();
    setDayState(d);
    setParams({ date: dateKey(d) });
  };
  const step = (dir: 1 | -1) => {
    if (view === 'day') setDay(addDays(day, dir).getTime());
    else if (view === 'week') setDay(addDays(day, 7 * dir).getTime());
    else setDay(addMonths(day, dir).getTime());
  };

  const calendar = useCalendarSources(day, view, s.settings.weekStart);
  const tasks = calendar.tasks;
  const scheduled = tasks.filter((t) => anchor(t) != null);
  const unscheduled = sortTasks(
    tasks.filter((t) => t.dueAt == null && t.startAt == null && !isDone(t)),
    'priority',
  );
  // One pass over the tasks; each cell reads its own list.
  const byDay = new Map<string, Task[]>();
  for (const t of scheduled) indexTaskDays(byDay, t);

  const timed = dayAgenda(scheduled, day);
  const entries = dayEntries(scheduled, day, timed);
  const monthEntries = orderMonthEntries(entries);
  const previewEntries = monthEntries.slice(0, 2);
  const weekStart = startOfWeek(day, s.settings.weekStart).getTime();
  const title = view === 'month' ? formatMonthYear(day) : view === 'week' ? formatWeekRangeShort(weekStart, addDays(weekStart, 6).getTime()) : formatDayShort(day);
  const unit = view === 'month' ? 'month' : view === 'week' ? 'week' : 'day';

  return (
    <div data-mobile-calendar data-view={view} class="pb-2">
      <h1 class="sr-only">Calendar</h1>
      {view !== 'month' && calendar.controls}
      <Segmented
        label="Calendar view"
        value={view}
        onChange={setView}
        className="flex h-[48px] w-full rounded-[14px] p-1"
        optionClassName="h-[38px] min-w-0 flex-1 justify-center rounded-[10px] px-0 text-[15px] font-semibold"
        options={[
          { value: 'day', label: 'Day' },
          { value: 'week', label: 'Week' },
          { value: 'month', label: 'Month' },
        ]}
      />

      <div class="mt-3.5 flex items-center gap-1.5">
        <h2 class="min-w-0 flex-1 text-[20px] leading-tight font-bold tracking-[-0.02em] break-words max-[359px]:text-[18px]" aria-live="polite">
          {title}
        </h2>
        <button type="button" class="h-10 shrink-0 rounded-[11px] border border-divider bg-elevated px-3.5 text-[14px] font-semibold hover:bg-hover max-[359px]:px-2.5 max-[359px]:text-[13px]" onClick={() => setDay(Date.now())}>
          Today
        </button>
        <button type="button" aria-label={`Previous ${unit}`} class="inline-flex size-10 shrink-0 items-center justify-center rounded-[11px] border border-divider bg-elevated hover:bg-hover" onClick={() => step(-1)}>
          <Icon name="chevronLeft" size={18} />
        </button>
        <button type="button" aria-label={`Next ${unit}`} class="inline-flex size-10 shrink-0 items-center justify-center rounded-[11px] border border-divider bg-elevated hover:bg-hover" onClick={() => step(1)}>
          <Icon name="chevronRight" size={18} />
        </button>
      </div>

      {view === 'month' && (
        <>
          <div class="mt-2.5">{calendar.controls}</div>
          <MonthDays
            calendarVariant
            day={day}
            weekStart={s.settings.weekStart}
            byDay={byDay}
            color={calendarColor}
            describeDay={describeCalendarDay}
            onPick={setDay}
          />
          <section aria-labelledby="m-cal-day" class="mt-4">
            <div class="mb-2.5 flex items-center justify-between gap-3">
              <h3 id="m-cal-day" class="min-w-0 truncate text-[18px] font-bold tracking-[-0.02em]">
                {formatDayShort(day)}
              </h3>
              {monthEntries.length > 2 && (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  class="inline-flex min-h-9 shrink-0 items-center gap-0.5 rounded-[8px] px-1.5 text-[14px] font-semibold text-accent transition-colors hover:bg-accent-soft"
                  onClick={() => setAgendaOpen(true)}
                >
                  <span>View all {monthEntries.length}</span>
                  <Icon name="chevronRight" size={15} />
                </button>
              )}
            </div>
            <MonthPreview entries={previewEntries} />
          </section>
        </>
      )}

      {view === 'week' && (
        <>
          <WeekDays day={day} weekStart={weekStart} byDay={byDay} color={calendarColor} onPick={setDay} />
          <section aria-labelledby="m-cal-day" class="mt-5">
            <h3 id="m-cal-day" class="mb-3 text-[19px] font-bold tracking-[-0.02em]">
              {formatDayShort(day, 'long')}
            </h3>
            <Agenda entries={entries} />
          </section>
        </>
      )}

      {view === 'day' && (
        <section aria-labelledby="m-cal-day" class="mt-5">
          <h3 id="m-cal-day" class="mb-3 text-[19px] font-bold tracking-[-0.02em]">
            {daySummary(entries.length, timed)}
          </h3>
          <Agenda entries={entries} />
          <FreeSlot day={day} timed={timed} onFallback={() => (unscheduled.length ? setUnscheduledOpen(true) : newTask({ dueAt: day, allDay: true }))} />
        </section>
      )}

      {/* Month and Week share the inline row; Day schedules from its free-slot card instead (MOBILE_ACTION). */}
      {view !== 'day' && (
        <MobileActionBar
          start={
            <button
              ref={unscheduledRef}
              type="button"
              aria-haspopup="dialog"
              class="h-11 w-full truncate rounded-[12px] border border-divider bg-elevated px-3 text-[15px] font-semibold hover:bg-hover"
              onClick={() => setUnscheduledOpen(true)}
            >
              Unscheduled <span class="tabular-nums">{unscheduled.length}</span>
            </button>
          }
          onAdd={() => openQuickAdd('', { dueAt: day, allDay: true })}
        />
      )}

      <UnscheduledSheet open={unscheduledOpen} tasks={unscheduled} day={day} onClose={closeUnscheduled} returnFocusTo={returnToUnscheduled} />
      <DayAgendaSheet open={agendaOpen} entries={monthEntries} day={day} onClose={() => setAgendaOpen(false)} />
    </div>
  );
}

/* ---------------- Month preview cards ---------------- */

function MonthPreview({ entries }: { entries: Entry[] }) {
  if (entries.length === 0) {
    return (
      <div class="rounded-[14px] border border-divider bg-elevated px-4 py-5 text-center">
        <p class="text-[14px] font-medium text-secondary">Nothing scheduled.</p>
      </div>
    );
  }
  return (
    <ul class="space-y-2.5" data-agenda>
      {entries.map((e) => (
        <MonthPreviewRow key={e.task.id} entry={e} />
      ))}
    </ul>
  );
}

function MonthPreviewRow({ entry }: { entry: Entry }) {
  const { task, start, minutes } = entry;
  const ev = eventOf(task);
  const done = isDone(task);
  const color = calendarColor(task);
  const subtitle = ev ? externalSubtitle(task) : calendarLabel(task);
  const when = minutes == null ? 'All day' : formatTimeShort(start);
  const uncategorised = !ev && !categoryOf(task);
  return (
    <li
      class={ev ? 'cal-mob-event' : 'cal-mob-task'}
      data-external={ev ? '' : undefined}
      data-done={done ? '' : undefined}
      style={{ '--entry': color }}
    >
      <div class="flex min-h-[58px] items-center gap-3 px-3.5 py-2.5">
        <span class="inline-flex size-6 shrink-0 items-center justify-center">
          <EntryMark task={task} size={18} />
        </span>
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-2.5 rounded-[8px] text-left focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={`${task.title}, ${when}, ${subtitle}${done ? ', done' : ''}`}
          onClick={() => openCalendarItem(task)}
        >
          <span class="min-w-0 flex-1" aria-hidden="true">
            <span class={`block truncate text-[15px] leading-snug font-semibold text-ink ${done ? 'text-mute line-through' : ''}`}>
              <Warning task={task} />
              {task.title}
            </span>
            <span
              class={`mt-0.5 block truncate text-[13px] leading-snug font-medium ${uncategorised ? 'text-mute' : 'cal-entry-label'}`}
            >
              {subtitle}
            </span>
          </span>
          <span class="shrink-0 text-[13px] font-medium text-secondary tabular-nums" aria-hidden="true">
            {when}
          </span>
        </button>
      </div>
    </li>
  );
}

/* ---------------- Day agenda bottom sheet ---------------- */

function DayAgendaSheet({ open, entries, day, onClose }: { open: boolean; entries: Entry[]; day: number; onClose: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState('*');
  useBackDismiss(open, onClose);
  useSwipeToDismiss(body, open, onClose);

  const validCategory = filter === '*' || filter === '' || state.value.categories.some((c) => c.id === filter);
  const activeFilter = validCategory ? filter : '*';

  const events = entries.filter((e) => eventOf(e.task));
  const allTasks = entries.filter((e) => !eventOf(e.task));
  const tasks = allTasks.filter((e) => activeFilter === '*' || (categoryOf(e.task)?.id ?? '') === activeFilter);

  const options = [
    { id: '*', name: 'All categories', color: '' },
    ...state.value.categories.map((c) => ({ id: c.id, name: c.name, color: categoryColorVar(c) })),
    { id: '', name: 'Uncategorised', color: 'var(--mute)' },
  ];
  const activeOption = options.find((o) => o.id === activeFilter) ?? options[0];
  const countLabel = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} · ${events.length} ${events.length === 1 ? 'event' : 'events'}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={formatDateLong(day)}
      className="sheet-dialog cal-agenda-sheet"
      footer={
        <button
          type="button"
          class="flex h-12 w-full items-center justify-center gap-2 rounded-[12px] bg-brand text-[15px] font-semibold text-on-inverse transition-colors hover:bg-brand-hover active:scale-[0.99]"
          onClick={() => openQuickAdd('', { dueAt: day, allDay: true })}
        >
          <Icon name="plus" size={18} />
          <span>Add task for {formatDate(day)}</span>
        </button>
      }
    >
      <div ref={body} class="px-[18px] pt-3 pb-4">
        <div class="mx-auto mb-3 h-1 w-10 rounded-full bg-mute/40" aria-hidden="true" />
        <header class="flex items-start justify-between gap-2">
          <h2 class="min-w-0 flex-1 text-[22px] leading-tight font-bold tracking-[-0.025em] text-ink [overflow-wrap:anywhere] max-[359px]:text-[20px]">
            {formatDateLong(day)}
          </h2>
          <IconButton icon="x" size="sm" label="Close day agenda" class="-mt-1 -mr-2 size-11 shrink-0" onClick={onClose} />
        </header>

        <div class="mt-1.5 flex items-center justify-between gap-2">
          <p class="min-w-0 text-[14px] text-secondary tabular-nums">{countLabel}</p>
          <Popover
            label="Filter tasks by category"
            width={230}
            panelClass="cal-panel cal-menu"
            trigger={(props) => (
              <button
                type="button"
                class="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-[8px] px-2 text-[14px] font-semibold text-accent transition-colors hover:bg-accent-soft"
                {...props}
              >
                <span class="max-w-[140px] truncate">{activeOption?.name}</span>
                <Icon name="chevronDown" size={14} />
              </button>
            )}
          >
            {(dismiss) =>
              options.map((o) => (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={activeFilter === o.id}
                  key={o.id}
                  class="flex min-h-10 w-full shrink-0 items-center gap-2.5 rounded-[8px] px-2.5 text-left text-sm transition-colors hover:bg-hover aria-checked:bg-accent-soft aria-checked:text-accent"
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
                  {activeFilter === o.id && <Icon name="check" size={14} class="text-accent" />}
                </button>
              ))
            }
          </Popover>
        </div>

        <div class="mt-4 space-y-2.5" data-day-agenda-list>
          {events.map(({ task, start, minutes }) => {
            const event = eventOf(task);
            if (!event) return null;
            const source = eventSource(event);
            const linked = state.value.tasks.find((t) => t.source === source);
            const color = calendarColor(task);
            const when = minutes == null ? eventTimeRange(event) : formatTimeShort(start);
            return (
              <article key={task.id} class="cal-mob-event p-3.5" style={{ '--entry': color }}>
                <div class="flex items-start gap-3">
                  <span class="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
                    <EntryMark task={task} size={18} />
                  </span>
                  <button
                    type="button"
                    class="min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => openCalendarItem(task)}
                  >
                    <span class="flex items-baseline justify-between gap-2">
                      <span class="min-w-0 flex-1 text-[16px] leading-snug font-bold text-ink [overflow-wrap:anywhere]">
                        {event.title}
                      </span>
                      {when && <span class="shrink-0 text-[13px] font-medium text-secondary tabular-nums">{when}</span>}
                    </span>
                    <span class="cal-entry-label mt-0.5 block text-[13px] font-medium [overflow-wrap:anywhere]">
                      {providerName(event.provider)} · {event.label || event.calendarId}
                    </span>
                    {event.location && (
                      <span class="mt-1 block text-[12px] text-secondary [overflow-wrap:anywhere]">{event.location}</span>
                    )}
                  </button>
                </div>
                <div class="mt-3 flex flex-wrap items-center gap-2">
                  <ProviderLink event={event} />
                  <button
                    type="button"
                    class={`inline-flex h-10 flex-1 items-center justify-center rounded-[10px] px-3 text-[13px] font-semibold whitespace-nowrap transition-colors ${
                      linked
                        ? 'border border-divider bg-elevated text-ink hover:bg-hover'
                        : 'bg-accent-soft text-accent ring-1 ring-accent/30 hover:bg-accent-soft/80'
                    }`}
                    onClick={() => {
                      if (linked) openTask(linked.id);
                      else newTask({ title: event.title, description: event.description, ...eventTimeline(event), source });
                    }}
                  >
                    {linked ? `Linked task${linked.deletedAt ? ' (Trash)' : ''}` : 'Create task'}
                  </button>
                </div>
              </article>
            );
          })}

          {tasks.map(({ task, start, minutes }) => {
            const done = isDone(task);
            const color = calendarColor(task);
            const catName = calendarLabel(task);
            const uncategorised = !categoryOf(task);
            const when = minutes == null ? 'All day' : formatTimeShort(start);
            return (
              <article
                key={task.id}
                data-done={done ? '' : undefined}
                class="cal-mob-task flex items-center gap-3 px-3.5 py-3"
                style={{ '--entry': color }}
              >
                <span class="inline-flex size-6 shrink-0 items-center justify-center">
                  <EntryMark task={task} size={18} />
                </span>
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-2.5 rounded-[8px] text-left focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => openCalendarItem(task)}
                >
                  <span class="min-w-0 flex-1">
                    <span class={`block text-[15px] leading-snug font-semibold text-ink [overflow-wrap:anywhere] ${done ? 'text-mute line-through' : ''}`}>
                      <Warning task={task} />
                      {task.title}
                    </span>
                    <span class={`mt-0.5 block text-[13px] leading-snug font-medium [overflow-wrap:anywhere] ${uncategorised ? 'text-mute' : 'cal-entry-label'}`}>
                      {catName}
                    </span>
                  </span>
                  <span class="shrink-0 text-[13px] font-medium text-secondary tabular-nums">{when}</span>
                </button>
              </article>
            );
          })}

          {events.length === 0 && tasks.length === 0 && (
            <div class="rounded-[14px] border border-dashed border-divider px-4 py-8 text-center">
              <p class="text-[15px] font-semibold text-ink">
                {allTasks.length > 0 ? 'No tasks in this category' : 'Nothing scheduled'}
              </p>
              <p class="mt-1 text-[13px] text-secondary">
                {allTasks.length > 0
                  ? 'Try another category or reset the filter to see all tasks.'
                  : 'Add a task for this date using the button below.'}
              </p>
              {allTasks.length > 0 && activeFilter !== '*' && (
                <button
                  type="button"
                  class="mt-3 inline-flex min-h-9 items-center rounded-[10px] bg-accent-soft px-3.5 text-[13px] font-semibold text-accent hover:bg-accent-soft/80"
                  onClick={() => setFilter('*')}
                >
                  Show all categories
                </button>
              )}
            </div>
          )}

          {events.length > 0 && tasks.length === 0 && (
            <div class="rounded-[14px] border border-dashed border-divider px-4 py-6 text-center">
              <p class="text-[14px] font-medium text-ink">
                {allTasks.length > 0 ? 'No tasks in this category' : 'No tasks scheduled for this date'}
              </p>
              {allTasks.length > 0 && activeFilter !== '*' && (
                <button
                  type="button"
                  class="mt-2.5 inline-flex min-h-9 items-center rounded-[10px] bg-accent-soft px-3.5 text-[13px] font-semibold text-accent hover:bg-accent-soft/80"
                  onClick={() => setFilter('*')}
                >
                  Show all categories
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/* ---------------- Agenda (Week & Day) ---------------- */

function Agenda({ entries }: { entries: Entry[] }) {
  if (entries.length === 0) {
    return <p class="rounded-[16px] border border-divider bg-elevated px-4 py-5 text-center text-[15px] text-secondary">Nothing scheduled.</p>;
  }
  return (
    <ul class="space-y-2.5" data-agenda>
      {entries.map((e) => (
        <AgendaRow key={e.task.id} entry={e} />
      ))}
    </ul>
  );
}

function AgendaRow({ entry }: { entry: Entry }) {
  const { task, start, minutes } = entry;

  const done = isDone(task);
  const [clock, period] = minutes == null ? ['All', 'day'] : timeParts(start);
  const meta = [calendarLabel(task), minutes == null ? null : durationShort(minutes)].filter(Boolean).join(' · ');
  const when = minutes == null ? 'All day' : formatTimeShort(start);
  return (
    <li class="cal-entry" data-external={eventOf(task) ? '' : undefined} data-done={done ? '' : undefined} style={{ '--entry': calendarColor(task) }}><EntryMark task={task}/>
      <button
        type="button"
        class="flex min-h-[60px] min-w-0 flex-1 items-center gap-3.5 rounded-[12px] py-2 text-left focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={`${task.title}, ${when}, ${meta}${done ? ', done' : ''}`}
        onClick={() => openCalendarItem(task)}
      >
        <span class="w-[52px] shrink-0 leading-tight tabular-nums" aria-hidden="true">
          <span class="block text-[15px] font-semibold">{clock}</span>
          {period && <span class="block text-[13px] text-secondary">{period}</span>}
        </span>

        <span class="min-w-0 flex-1" aria-hidden="true">
          <span class="mt-0.5 block text-[14px] text-secondary [overflow-wrap:anywhere]">{meta}</span>
          <span class={`block text-[16px] leading-snug font-semibold [overflow-wrap:anywhere] ${done ? 'text-mute line-through' : ''}`}><Warning task={task}/>{task.title}</span>
        </span>
      </button>
      {!eventOf(task) && <TaskMenu calendar task={task} size="md" sheet triggerClass="size-11 shrink-0" />}
    </li>
  );
}

/* ---------------- Day: free slot ---------------- */

function FreeSlot({ day, timed, onFallback }: { day: number; timed: readonly AgendaItem[]; onFallback: () => void }) {
  const slot = findFreeSlot(timed, day, { startHour: WORK_START_HOUR, endHour: WORK_END_HOUR });
  const hours = `${formatTimeShort(new Date(day).setHours(WORK_START_HOUR, 0, 0, 0))}–${formatTimeShort(new Date(day).setHours(WORK_END_HOUR, 0, 0, 0))}`;
  const schedule = () => {
    if (!slot) return onFallback();
    // Prefill the slot, capped at an hour so one task doesn't claim a whole free afternoon.
    newTask({ startAt: slot.start, dueAt: Math.min(slot.end, slot.start + HOUR), allDay: false, reminderMinutes: state.value.settings.defaultReminder });
  };
  return (
    <section data-free-slot={slot ? 'open' : 'none'} aria-label="Free time" class="mt-5 rounded-[16px] border border-accent/20 bg-accent-soft px-4 py-4">
      <p class="text-[17px] font-semibold [overflow-wrap:anywhere]">
        {slot ? `Free from ${formatTimeShort(slot.start)} to ${formatTimeShort(slot.end)}` : 'No open time left in working hours'}
      </p>
      {!slot && <p class="mt-1 text-[14px] text-secondary">Working hours are {hours}. You can still schedule a task for this day.</p>}
      <button type="button" class="mt-2 inline-flex min-h-11 items-center gap-1.5 text-[15px] font-semibold text-accent" onClick={schedule}>
        Schedule a task
        <Icon name="arrowRight" size={16} />
      </button>
    </section>
  );
}

/* ---------------- Unscheduled sheet ---------------- */

function UnscheduledSheet({ open, tasks, day, onClose, returnFocusTo }: {
  open: boolean; tasks: Task[]; day: number; onClose: () => void; returnFocusTo: () => HTMLButtonElement | null;
}) {
  const body = useRef<HTMLDivElement>(null);
  useBackDismiss(open, onClose);
  useSwipeToDismiss(body, open, onClose);
  const place = (task: Task) =>
    commit(`Scheduled “${truncate(task.title)}” for ${formatDayShort(day)}`, (d) => {
      const t = d.tasks.find((x) => x.id === task.id);
      if (!t) return;
      Object.assign(t, { dueAt: startOfDay(day).getTime(), startAt: null, allDay: true, updatedAt: Date.now() });
    });
  return (
    <Dialog open={open} onClose={onClose} returnFocusTo={returnFocusTo} title={`Unscheduled (${tasks.length})`} className="sheet-dialog">
      <div ref={body} class="px-[18px] pt-1 pb-[max(18px,env(safe-area-inset-bottom))]">
        {tasks.length === 0 ? (
          <p class="py-6 text-center text-[15px] text-secondary">Every open task has a date.</p>
        ) : (
          <ul class="divide-y divide-divider">
            {tasks.map((t) => (
              <li key={t.id} class="flex items-center gap-2 py-2">
                <button type="button" class="min-h-11 min-w-0 flex-1 text-left text-[15px] font-semibold [overflow-wrap:anywhere]" onClick={() => openTask(t.id)}>
                  {t.title}
                </button>
                <button
                  type="button"
                  aria-label={`Schedule “${t.title}” on ${formatDateLong(day)}`}
                  class="h-11 shrink-0 rounded-[12px] border border-divider bg-elevated px-3 text-[14px] font-semibold text-accent hover:bg-hover"
                  onClick={() => place(t)}
                >
                  {formatDayShort(day)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
