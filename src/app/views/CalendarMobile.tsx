import { EntryMark, Warning } from '../components/CalendarEntry';
import { MonthDays, WeekDays } from '../components/MobileDates';
import { useCalendarSources } from '../components/CalendarSources';
import { calendarColor, calendarLabel, eventOf, openCalendarItem } from '../lib/calendar-view';
import { useRef, useState } from 'preact/hooks';
import { MobileActionBar } from '../components/MobileChrome';
import { TaskMenu } from '../components/TaskItems';
import { type AgendaItem, dayAgenda, daySummary, durationShort, findFreeSlot } from '../lib/agenda';
import {
  HOUR,
  addDays,
  addMonths,
  dateKey,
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
import { Dialog, Segmented } from '../ui/primitives';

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

/** Calendar on phones: Day, Week and Month share the toolbar, the selected date and the action row (frames 07–09). */
export function MobileCalendar() {
  const s = state.value;
  const [view, setViewState] = useState<View>(readView);
  const [day, setDayState] = useState<number>(readDay);
  const [unscheduledOpen, setUnscheduledOpen] = useState(false);
  // The action row unmounts while a sheet is open, so focus goes back to the Unscheduled button when it mounts again.
  const refocus = useRef(false);
  const unscheduledRef = (el: HTMLButtonElement | null) => {
    if (el && refocus.current) {
      refocus.current = false;
      el.focus();
    }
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
  for (const t of scheduled) {
    const k = dateKey(anchor(t) as number);
    const list = byDay.get(k);
    if (list) list.push(t);
    else byDay.set(k, [t]);
  }

  const timed = dayAgenda(scheduled, day);
  const entries = dayEntries(scheduled, day, timed);
  const weekStart = startOfWeek(day, s.settings.weekStart).getTime();
  const title = view === 'month' ? formatMonthYear(day) : view === 'week' ? formatWeekRangeShort(weekStart, addDays(weekStart, 6).getTime()) : formatDayShort(day);
  const unit = view === 'month' ? 'month' : view === 'week' ? 'week' : 'day';

  return (
    <div data-mobile-calendar data-view={view} class="pb-2">
      <h1 class="sr-only">Calendar</h1>
      {calendar.controls}
      <Segmented
        label="Calendar view"
        value={view}
        onChange={setView}
        className="flex h-[52px] w-full rounded-[14px] p-1"
        optionClassName="h-11 min-w-0 flex-1 justify-center rounded-[11px] px-0 text-[15px] font-semibold"
        options={[
          { value: 'day', label: 'Day' },
          { value: 'week', label: 'Week' },
          { value: 'month', label: 'Month' },
        ]}
      />

      <div class="mt-4 flex items-center gap-2">
        <h2 class="min-w-0 flex-1 text-[20px] leading-tight font-bold tracking-[-0.02em] break-words max-[359px]:text-[18px]" aria-live="polite">
          {title}
        </h2>
        <button type="button" class="h-11 shrink-0 rounded-[12px] border border-divider bg-elevated px-4 text-[15px] font-semibold hover:bg-hover" onClick={() => setDay(Date.now())}>
          Today
        </button>
        <button type="button" aria-label={`Previous ${unit}`} class="inline-flex size-11 shrink-0 items-center justify-center rounded-[12px] border border-divider bg-elevated hover:bg-hover" onClick={() => step(-1)}>
          <Icon name="chevronLeft" size={18} />
        </button>
        <button type="button" aria-label={`Next ${unit}`} class="inline-flex size-11 shrink-0 items-center justify-center rounded-[12px] border border-divider bg-elevated hover:bg-hover" onClick={() => step(1)}>
          <Icon name="chevronRight" size={18} />
        </button>
      </div>

      {view === 'month' && (
        <>
          <MonthDays day={day} weekStart={s.settings.weekStart} byDay={byDay} color={calendarColor} onPick={setDay} />
          <section aria-labelledby="m-cal-day" class="mt-5">
            <div class="mb-3 flex items-center justify-between gap-3">
              <h3 id="m-cal-day" class="text-[19px] font-bold tracking-[-0.02em]">
                {formatDayShort(day)}
              </h3>
              {entries.length > 0 && (
                <button type="button" class="inline-flex min-h-11 items-center gap-1 text-[15px] font-semibold text-accent" onClick={() => setView('day')}>
                  {entries.length} {entries.length === 1 ? 'event' : 'events'}
                  <Icon name="chevronRight" size={16} />
                </button>
              )}
            </div>
            <Agenda entries={entries} />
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

      <UnscheduledSheet open={unscheduledOpen} tasks={unscheduled} day={day} onClose={closeUnscheduled} />
    </div>
  );
}

/* ---------------- Agenda ---------------- */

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

function UnscheduledSheet({ open, tasks, day, onClose }: { open: boolean; tasks: Task[]; day: number; onClose: () => void }) {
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
    <Dialog open={open} onClose={onClose} title={`Unscheduled (${tasks.length})`} className="sheet-dialog">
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
