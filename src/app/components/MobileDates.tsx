import { HOUR, addDays, dateKey, formatDateLong, formatMonthYear, formatWeekday, isSameDay, startOfMonth, startOfWeek } from '../lib/dates';
import { state } from '../lib/store';
import { sortTasks } from '../lib/tasks';
import type { Task } from '../lib/types';
import { categoryColorVar } from '../ui/primitives';

export function taskCategory(task: Task) {
  return task.categoryId ? state.value.categories.find((c) => c.id === task.categoryId) : null;
}

/* ---------------- Date pickers ---------------- */

/** Arrow keys move the selection (±1 day, ±1 week) and keep focus on the newly selected date. */
function onGridKey(e: KeyboardEvent, day: number, onPick: (d: number) => void, vertical: boolean) {
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: vertical ? -7 : 0, ArrowDown: vertical ? 7 : 0 }[e.key];
  if (!delta) return;
  e.preventDefault();
  const next = addDays(day, delta).getTime();
  onPick(next);
  const root = (e.currentTarget as HTMLElement | null) ?? null;
  requestAnimationFrame(() => root?.querySelector<HTMLElement>(`[data-date="${dateKey(next)}"]`)?.focus());
}

function DayButton({
  d,
  selected,
  muted,
  tasks,
  emphasis,
  onPick,
  color,
  calendarVariant = false,
  describeDay,
}: {
  d: number;
  selected: boolean;
  muted: boolean;
  tasks: readonly Task[];
  emphasis?: boolean;
  onPick: (d: number) => void;
  color?: (t: Task) => string;
  calendarVariant?: boolean;
  describeDay?: (d: number, tasks: readonly Task[], today: boolean) => string;
}) {
  const today = isSameDay(d, Date.now());
  const dots = sortTasks([...tasks], 'due').slice(0, 3);
  const n = tasks.length;
  const label = describeDay ? describeDay(d, tasks, today) : `${formatDateLong(d)}${n ? `, ${n} ${n === 1 ? 'event' : 'events'}` : ''}`;

  if (calendarVariant) {
    return (
      <button
        type="button"
        data-date={dateKey(d)}
        data-today={today ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
        tabIndex={selected ? 0 : -1}
        aria-pressed={selected}
        aria-current={today ? 'date' : undefined}
        aria-label={label}
        onClick={() => onPick(d)}
        class="group flex h-[50px] w-full flex-col items-center justify-center focus-visible:outline-none max-[359px]:h-[46px]"
      >
        <span
          class={`inline-flex h-[44px] w-[42px] flex-col items-center justify-center gap-[3px] rounded-[12px] transition-colors group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-ring max-[359px]:h-[42px] max-[359px]:w-[38px] ${
            selected
              ? 'bg-accent-soft font-bold text-ink ring-2 ring-accent ring-inset'
              : today
                ? 'border border-accent/55 bg-elevated font-bold text-accent group-hover:bg-accent-soft/60'
                : `${muted ? 'font-normal text-mute' : 'font-semibold text-ink'} group-hover:bg-hover`
          }`}
        >
          <span class={`text-[15px] leading-none tabular-nums max-[359px]:text-[14px] ${selected && today ? 'text-accent' : ''}`}>
            {new Date(d).getDate()}
          </span>
          <span class="flex h-[5px] items-center gap-[3px]" aria-hidden="true">
            {dots.map((t) => (
              <span key={t.id} class="size-[5px] rounded-full" style={{ backgroundColor: color ? color(t) : categoryColorVar(taskCategory(t)) }} />
            ))}
          </span>
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-date={dateKey(d)}
      tabIndex={selected ? 0 : -1}
      aria-pressed={selected}
      aria-current={today ? 'date' : undefined}
      aria-label={label}
      onClick={() => onPick(d)}
      class="group flex h-12 w-full flex-col items-center justify-start focus-visible:outline-none"
    >
      <span
        class={`inline-flex size-10 items-center justify-center rounded-[13px] text-[16px] tabular-nums transition-colors group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-ring ${
          selected
            ? 'bg-brand font-semibold text-on-inverse'
            : today
              ? 'font-bold text-accent ring-1 ring-accent/60 ring-inset'
              : `${emphasis ? 'font-semibold' : ''} ${muted ? 'text-mute' : 'text-ink'} group-hover:bg-hover`
        }`}
      >
        {new Date(d).getDate()}
      </span>
      <span class="mt-0.5 flex h-1.5 items-center gap-[3px]" aria-hidden="true">
        {dots.map((t) => (
          <span key={t.id} class="size-1.5 rounded-full" style={{ backgroundColor: color ? color(t) : categoryColorVar(taskCategory(t)) }} />
        ))}
      </span>
    </button>
  );
}

function Weekdays({ start }: { start: number }) {
  return (
    <div class="grid grid-cols-7 text-center text-[13px] font-medium text-secondary" aria-hidden="true">
      {Array.from({ length: 7 }, (_, i) => {
        const d = addDays(start, i).getTime();
        return <span key={d}>{formatWeekday(d, 'narrow')}</span>;
      })}
    </div>
  );
}

/** The complete month (five or six rows) in the user's local time. Tapping a date selects it; there is no drag. */
export function MonthDays({
  day,
  weekStart,
  byDay,
  onPick,
  color,
  calendarVariant = false,
  describeDay,
}: {
  color?: (t: Task) => string;
  day: number;
  weekStart: 0 | 1;
  byDay?: Map<string, Task[]>;
  onPick: (d: number) => void;
  calendarVariant?: boolean;
  describeDay?: (d: number, tasks: readonly Task[], today: boolean) => string;
}) {
  const first = startOfMonth(day);
  const gridStart = startOfWeek(first, weekStart);
  const inMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const lead = Math.round((first.getTime() - gridStart.getTime()) / (24 * HOUR));
  const weeks = Math.ceil((lead + inMonth) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i).getTime());
  return (
    <div class={calendarVariant ? 'mt-3' : 'mt-4'} data-weeks={weeks}>
      <Weekdays start={gridStart.getTime()} />
      {/* Arrow keys move between the date buttons inside (roving focus). */}
      <fieldset class={calendarVariant ? 'mt-1.5 grid min-w-0 grid-cols-7 gap-y-0.5' : 'mt-2 grid min-w-0 grid-cols-7 gap-y-1'} onKeyDown={(e) => onGridKey(e, day, onPick, true)}>
        <legend class="sr-only">{formatMonthYear(day)}</legend>
        {days.map((d) => (
          <DayButton
            color={color}
            key={d}
            d={d}
            selected={isSameDay(d, day)}
            muted={new Date(d).getMonth() !== first.getMonth()}
            tasks={byDay?.get(dateKey(d)) ?? []}
            onPick={onPick}
            calendarVariant={calendarVariant}
            describeDay={describeDay}
          />
        ))}
      </fieldset>
    </div>
  );
}

export function WeekDays({ day, weekStart, byDay, onPick, color }: { color?: (t: Task) => string; day: number; weekStart: number; byDay: Map<string, Task[]>; onPick: (d: number) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i).getTime());
  return (
    <div class="mt-4">
      <Weekdays start={weekStart} />
      {/* Arrow keys move between the date buttons inside (roving focus). */}
      <fieldset class="mt-2 grid min-w-0 grid-cols-7" onKeyDown={(e) => onGridKey(e, day, onPick, false)}>
        <legend class="sr-only">Week of {formatDateLong(weekStart)}</legend>
        {days.map((d) => (
          <DayButton color={color} key={d} d={d} selected={isSameDay(d, day)} muted={false} emphasis tasks={byDay.get(dateKey(d)) ?? []} onPick={onPick} />
        ))}
      </fieldset>
    </div>
  );
}
