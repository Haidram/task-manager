import { useEffect, useRef, useState } from 'preact/hooks';
import { TimeGrid, type TimeGridProps } from '../components/TimeGrid';
import { type AgendaItem, agendaSummary, agendaTitle, dayAgenda, durationLabel } from '../lib/agenda';
import {
  DAY,
  addDays,
  addMonths,
  dateKey,
  formatDateLong,
  formatMonthYear,
  formatTime,
  formatWeekday,
  formatWeekRange,
  fromDateKey,
  isSameDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from '../lib/dates';
import { commit, liveTasks, state, truncate } from '../lib/store';
import { isDone, isOverdue, sortTasks } from '../lib/tasks';
import { movePatch, resizePatch, schedulePatch, taskSpan } from '../lib/time-grid';
import type { Task } from '../lib/types';
import { getParam, newTask, openTask, setParams } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, CATEGORY_DOT, categoryColorVar, IconButton, Segmented } from '../ui/primitives';

type View = 'day' | 'week' | 'month';

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

const slot = (t: number) => `${formatWeekday(t)} ${formatTime(t)}`;

/** Apply a time-grid change as one undoable commit; the Undo toast rolls it back. */
function patchTask(task: Task, label: string, patch: Partial<Task>) {
  commit(label, (d) => {
    const t = d.tasks.find((x) => x.id === task.id);
    if (t) Object.assign(t, patch, { updatedAt: Date.now() });
  });
}

/** Drop a task on the grid at `start`: undated tasks become a time block, dated ones keep their length and timing mode. */
function placeOnGrid(task: Task, start: number) {
  const fresh = state.value.tasks.find((t) => t.id === task.id) ?? task;
  if (fresh.startAt == null && fresh.dueAt == null) patchTask(fresh, `Scheduled “${truncate(fresh.title)}” for ${slot(start)}`, schedulePatch(fresh, start));
  else patchTask(fresh, `Moved “${truncate(fresh.title)}” to ${slot(start)}`, movePatch(fresh, start));
}

function resizeOnGrid(task: Task, end: number) {
  const fresh = state.value.tasks.find((t) => t.id === task.id) ?? task;
  const span = taskSpan(fresh);
  patchTask(fresh, `“${truncate(fresh.title)}” now ends at ${formatTime(span ? Math.max(end, span.start) : end)}`, resizePatch(fresh, end));
}

function moveTaskTo(task: Task, when: number, allDay: boolean) {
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


export function Calendar() {
  const s = state.value;
  const initialView = (getParam('view') as View) || 'month';
  const [view, setViewState] = useState<View>(['day', 'week', 'month'].includes(initialView) ? initialView : 'month');
  const [cursor, setCursorState] = useState<number>(() => {
    const p = getParam('date');
    return p ? fromDateKey(p).getTime() : startOfDay(Date.now()).getTime();
  });
  const [dragId, setDragId] = useState<string | null>(null);
  const [unscheduledOpen, setUnscheduledOpen] = useState(false);
  const [visibleCategories, setVisibleCategories] = useState<Record<string, boolean>>({ work: true, product: true, personal: true });
  const [pickedDay, setPickedDay] = useState<number | null>(null);

  useEffect(() => {
    if (!unscheduledOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUnscheduledOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [unscheduledOpen]);

  // Below 1100px the week shows three days at a time; below 768px it falls back to the Day view.
  const threeDay = !useMedia('(min-width: 1100px)');
  const dayOnly = !useMedia('(min-width: 768px)');
  const shown: View = view === 'week' && dayOnly ? 'day' : view;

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

  const tasks = liveTasks.value;
  const isVisible = (t: Task) => {
    const category = t.categoryId ? s.categories.find((c) => c.id === t.categoryId) : null;
    const group = categoryGroup(category?.name ?? '');
    return group == null || visibleCategories[group] !== false;
  };
  const scheduled = tasks.filter((t) => (t.dueAt != null || t.startAt != null) && isVisible(t));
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
        ? formatDateLong(cursor)
        : formatWeekRange(weekStart.getTime(), addDays(weekStart, 6).getTime());

  const dnd = { dragId, setDragId, dragTask };
  const gridProps: GridProps = {
    tasks: scheduled,
    external: dnd,
    onOpen: (t) => openTask(t.id),
    onMove: placeOnGrid,
    onResize: resizeOnGrid,
    onMoveAllDay: (t, day) => moveTaskTo(t, day, true),
    onCreate: (startAt, dueAt) => newTask({ startAt, dueAt, allDay: false }),
    onDropExternal: placeOnGrid,
    renderAllDay: (t) => <Chip task={t} dnd={dnd} compact />,
  };

  return (
    <div>
      <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-[31px] leading-tight font-bold tracking-[-0.035em]">Calendar</h1>
        <div class="flex flex-wrap items-center gap-3">
          <Button size="md" class="h-[38px] min-w-[170px] justify-between rounded-[9px] px-3" onClick={() => setUnscheduledOpen(true)}>Unscheduled {unscheduled.length}<span aria-hidden="true">›</span></Button>
          <Segmented label="Calendar view" value={shown} onChange={setView} className="h-[42px] w-[244px] justify-between rounded-[9px] p-[3px]" optionClassName="h-[34px] w-[78px] justify-center px-0" options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} />
        </div>
      </div>

      <div class="mb-4 flex flex-wrap items-center gap-2.5">
        <Button size="sm" class="h-9 w-[78px]" onClick={() => { const now = startOfDay(Date.now()).getTime(); setCursor(now); setPickedDay(now); }}>Today</Button>
        <div class="flex gap-1">
          <IconButton icon="chevronLeft" size="sm" label={`Previous ${shown}`} class="size-9" onClick={() => step(-1)} />
          <IconButton icon="chevronRight" size="sm" label={`Next ${shown}`} class="size-9" onClick={() => step(1)} />
        </div>
        <h2 class="ml-1 text-[21px] font-bold tracking-tight" aria-live="polite">{title}</h2>
        <fieldset class="ml-auto flex items-center gap-3">
          <legend class="sr-only">Filter by category</legend>
          {(['work', 'product', 'personal'] as const).map((group) => {
            const active = visibleCategories[group];
            return <button type="button" aria-pressed={active} key={group} onClick={() => setVisibleCategories((v) => ({ ...v, [group]: !v[group] }))} class={`inline-flex items-center gap-1.5 text-xs text-secondary transition-opacity ${active ? '' : 'opacity-40'}`}><span class="size-[9px] rounded-full" style={{ backgroundColor: legendColor(group) }} />{group[0]?.toUpperCase()}{group.slice(1)}</button>;
          })}
        </fieldset>
      </div>

      {shown === 'month' ? (
        <MonthGrid cursor={cursor} tasks={scheduled} weekStart={s.settings.weekStart} dnd={dnd} pickedDay={pickedDay} onPickDay={(d) => setPickedDay(d)} />
      ) : shown === 'day' ? (
        <DayLayout
          day={startOfDay(cursor).getTime()}
          tasks={scheduled}
          grid={gridProps}
          stacked={threeDay}
          mobile={dayOnly}
          onSchedule={(day) => (unscheduled.length ? setUnscheduledOpen(true) : newTask({ dueAt: day, allDay: true }))}
        />
      ) : (
        <div class="w-full max-w-[1062px]">
          <TimeGrid {...gridProps} days={Array.from({ length: 7 }, (_, i) => addDays(weekStart, i).getTime())} visibleDays={threeDay ? 3 : undefined} />
        </div>
      )}
      <p class="mt-3 text-[13px] text-secondary">Drag a task to reschedule it or select an empty slot to add a task.</p>

      {/* While a task is dragged out of the drawer, the backdrop lets the drop through to the calendar. */}
      {unscheduledOpen && <div class={`fixed inset-0 z-40 flex justify-end transition-colors ${dragId ? 'pointer-events-none bg-transparent' : 'bg-black/40'}`}>
        <button type="button" aria-label="Close unscheduled tasks" class="absolute inset-0 size-full cursor-default" onClick={() => setUnscheduledOpen(false)} />
        <div role="dialog" aria-modal="true" aria-labelledby="unscheduled-title" class="pointer-events-auto relative flex h-full w-full max-w-[380px] flex-col border-l border-divider bg-panel shadow-float" onDragOver={(e) => { if (dragTask && (dragTask.dueAt != null || dragTask.startAt != null)) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (!dragTask) return; commit(`Unscheduled “${truncate(dragTask.title)}”`, (d) => { const t = d.tasks.find((x) => x.id === dragTask.id); if (t) Object.assign(t, { dueAt: null, startAt: null, allDay: false, recurrence: null, updatedAt: Date.now() }); }); setDragId(null); }}>
          <div class="flex items-center justify-between border-b border-divider px-5 py-4"><h2 id="unscheduled-title" class="text-lg font-semibold">Unscheduled <span class="text-secondary">{unscheduled.length}</span></h2><IconButton icon="x" label="Close unscheduled tasks" onClick={() => setUnscheduledOpen(false)} /></div>
          {unscheduled.length === 0 ? <p class="px-5 py-8 text-center text-sm text-mute">Every open task has a date.</p> : <ul class="min-h-0 flex-1 space-y-1 overflow-y-auto p-3">{unscheduled.map((t) => <li key={t.id}><Chip task={t} dnd={dnd} /></li>)}</ul>}
          <p class="border-t border-divider px-5 py-3 text-xs text-secondary">Drag a task onto the calendar to schedule it.</p>
        </div>
      </div>}
    </div>
  );
}

type GridProps = Omit<TimeGridProps, 'days'>;

/* ---------------- Day ---------------- */

const COMPACT_GRID_PX = 280;
/** The 508px card minus its 1px top and bottom border, so the grid isn't clipped. */
const CARD_INNER_PX = 506;

/**
 * The day's grid beside its agenda in one card. Below 1100px the agenda moves under the grid;
 * below 768px it comes first and the grid starts as a short timeline that can be expanded.
 */
function DayLayout({ day, tasks, grid, stacked, mobile, onSchedule }: { day: number; tasks: Task[]; grid: GridProps; stacked: boolean; mobile: boolean; onSchedule: (day: number) => void }) {
  const [highlight, setHighlight] = useState<{ id: string; seq: number } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const items = dayAgenda(tasks, day);
  const show = (id: string) => {
    if (mobile) setExpanded(true);
    setHighlight((h) => ({ id, seq: (h?.seq ?? 0) + 1 }));
  };
  return (
    <div class="w-full max-w-[1062px]">
      <div class={`flex overflow-hidden rounded-[16px] border border-divider bg-elevated ${stacked ? 'flex-col' : 'h-[508px] flex-row'}`}>
        <div class={`min-w-0 flex-1 ${mobile ? 'order-2' : ''}`}>
          {mobile && (
            <div class="flex items-center justify-between border-b border-divider py-1.5 pr-2 pl-4">
              <span class="text-[13px] font-semibold text-secondary">Timeline</span>
              <Button size="sm" variant="ghost" aria-expanded={expanded} aria-controls="day-grid" onClick={() => setExpanded((e) => !e)}>
                {expanded ? 'Collapse' : 'Expand'}
              </Button>
            </div>
          )}
          <div id="day-grid">
            <TimeGrid {...grid} days={[day]} framed={false} height={mobile && !expanded ? COMPACT_GRID_PX : stacked ? 508 : CARD_INNER_PX} highlight={highlight} />
          </div>
        </div>
        <DayAgenda
          day={day}
          items={items}
          onShow={show}
          onSchedule={() => onSchedule(day)}
          class={stacked ? `border-divider ${mobile ? 'order-1 border-b' : 'border-t'}` : 'w-[302px] shrink-0 border-l border-divider'}
        />
      </div>
    </div>
  );
}

function DayAgenda({ day, items, onShow, onSchedule, class: cls }: { day: number; items: AgendaItem[]; onShow: (id: string) => void; onSchedule: () => void; class: string }) {
  const schedule = (
    <Button icon="plus" class="mt-4 h-[42px] w-full shrink-0" onClick={onSchedule}>
      Schedule task
    </Button>
  );
  return (
    <section aria-labelledby="agenda-title" class={`flex min-h-0 flex-col p-[21px] ${cls}`}>
      <h3 id="agenda-title" class="text-lg leading-6 font-semibold">{agendaTitle(day)}</h3>
      {items.length === 0 ? (
        <div class="flex flex-1 flex-col justify-center py-6 text-center">
          <p class="text-[15px] font-semibold">Nothing scheduled</p>
          <p class="mt-1 text-[13px] text-secondary">Select a time on the grid or schedule a task.</p>
        </div>
      ) : (
        <>
          <p class="mt-1 text-[13px] text-secondary">{agendaSummary(items)}</p>
          <ul class="-mx-1 mt-3 min-h-0 flex-1 divide-y divide-divider overflow-y-auto px-1">
            {items.map(({ task, start, minutes }) => (
              <li key={task.id}>
                <button type="button" class="flex w-full items-center gap-3 rounded-sm py-3 text-left hover:bg-hover/60 focus-visible:outline-2 focus-visible:outline-ring" aria-label={`${task.title}, ${formatTime(start)}, ${durationLabel(minutes)}. Show on the grid`} onClick={() => onShow(task.id)}>
                  <span class="min-w-0 flex-1">
                    <span class="block text-[13px] leading-4 font-semibold text-secondary tabular-nums">{formatTime(start)}</span>
                    <span class={`mt-0.5 block truncate text-[15px] leading-5 font-semibold ${isDone(task) ? 'text-mute line-through' : ''}`}>{task.title}</span>
                  </span>
                  <span class="shrink-0 text-xs text-secondary tabular-nums">{durationLabel(minutes)}</span>
                </button>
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
  const cat = task.categoryId ? state.value.categories.find((c) => c.id === task.categoryId) : null;
  const overdue = isOverdue(task);
  const time = !task.allDay && (task.startAt ?? task.dueAt) != null ? formatTime((task.startAt ?? task.dueAt) as number) : null;
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => {
        dnd.setDragId(task.id);
        e.dataTransfer?.setData('text/plain', task.id);
      }}
      onDragEnd={() => dnd.setDragId(null)}
      onClick={(e) => {
        e.stopPropagation();
        openTask(task.id);
      }}
      title={`${task.title}${time ? ` · ${time}` : ''}`}
      class={`flex w-full min-w-0 cursor-grab items-center gap-1.5 rounded-[4px] border px-1.5 text-left text-xs transition-[opacity,background-color] hover:bg-hover active:cursor-grabbing ${compact ? 'h-5' : 'h-7'} ${
        overdue ? 'border-danger/30 bg-danger-soft' : 'border-divider bg-elevated'
      } ${dnd.dragId === task.id ? 'opacity-40' : ''}`}
    >
      <span class={`size-1.5 shrink-0 rounded-full ${cat ? CATEGORY_DOT[cat.color] : 'bg-mute'}`} aria-hidden="true" />
      {time && !compact && <span class="shrink-0 text-mute tabular-nums">{time}</span>}
      <span class={`truncate ${isDone(task) ? 'text-mute line-through' : ''}`}>{task.title}</span>
    </button>
  );
}

function categoryGroup(name: string): 'work' | 'product' | 'personal' | null {
  const value = name.trim().toLowerCase();
  return value === 'work' ? 'work' : value === 'product' ? 'product' : value === 'personal' ? 'personal' : null;
}

const LEGEND_DEFAULT = { work: 'var(--category-work)', product: 'var(--category-product)', personal: 'var(--category-personal)' } as const;

/** The legend shows the colour of the user's own category with that name, falling back to the design colour. */
function legendColor(group: keyof typeof LEGEND_DEFAULT): string {
  const category = state.value.categories.find((c) => categoryGroup(c.name) === group);
  return category ? categoryColorVar(category) : LEGEND_DEFAULT[group];
}

function categoryColor(task: Task): string {
  const category = task.categoryId ? state.value.categories.find((c) => c.id === task.categoryId) : null;
  return categoryColorVar(category);
}

function MonthChip({ task, dnd }: { task: Task; dnd: Dnd }) {
  const category = task.categoryId ? state.value.categories.find((c) => c.id === task.categoryId) : null;
  const time = !task.allDay && (task.startAt ?? task.dueAt) != null ? formatTime((task.startAt ?? task.dueAt) as number) : 'All day';
  const color = categoryColor(task);
  return <button type="button" draggable onDragStart={(e) => { dnd.setDragId(task.id); e.dataTransfer?.setData('text/plain', task.id); }} onDragEnd={() => dnd.setDragId(null)} onClick={(e) => { e.stopPropagation(); openTask(task.id); }} title={`${task.title} · ${time} · ${category?.name ?? 'Uncategorized'}`} class={`flex h-[19px] w-full max-w-[137px] cursor-grab items-center overflow-hidden rounded-[5px] border-l-2 px-1.5 text-left text-[12px] leading-none font-semibold active:cursor-grabbing ${dnd.dragId === task.id ? 'opacity-40' : ''}`} style={{ color, borderLeftColor: color, backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)` }}><span class="truncate">{task.title}</span></button>;
}

function MobileDayList({ day, tasks, dnd }: { day: number; tasks: Task[]; dnd: Dnd }) {
  const list = sortTasks(tasks.filter((t) => isSameDay(t.startAt ?? t.dueAt ?? 0, day)), 'due');
  return <section aria-labelledby="mobile-day-title" class="rounded-md border border-divider bg-elevated p-3"><div class="mb-2 flex items-center justify-between"><h3 id="mobile-day-title" class="text-sm font-semibold">{formatDateLong(day)}</h3><button type="button" class="text-xs font-medium text-accent" onClick={() => newTask({ dueAt: day, allDay: true })}>Add task</button></div>{list.length ? <ul class="space-y-1">{list.map((task) => <li key={task.id}><Chip task={task} dnd={dnd} /></li>)}</ul> : <p class="text-sm text-mute">No tasks scheduled.</p>}</section>;
}

/* ---------------- Month ---------------- */

function MonthGrid({ cursor, tasks, weekStart, dnd, pickedDay, onPickDay }: { cursor: number; tasks: Task[]; weekStart: 0 | 1; dnd: Dnd; pickedDay: number | null; onPickDay: (d: number) => void }) {
  const first = startOfMonth(cursor);
  const gridStart = startOfWeek(first, weekStart);
  const weeks = Math.ceil(((first.getTime() - gridStart.getTime()) / DAY + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i).getTime());
  const [overDay, setOverDay] = useState<string | null>(null);
  const [moreDay, setMoreDay] = useState<string | null>(null);
  const morePanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (moreDay == null) return;
    const onPointer = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (morePanel.current?.contains(target) || target.closest(`[data-more-trigger="${moreDay}"]`)) return;
      setMoreDay(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreDay(null); };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreDay]);
  const byDay = new Map<string, Task[]>();
  for (const t of tasks) {
    const a = t.startAt ?? t.dueAt;
    if (a == null) continue;
    const k = dateKey(a);
    byDay.set(k, [...(byDay.get(k) ?? []), t]);
  }
  const today = Date.now();
  // Cells share a fixed 470px: 94px tall in 5-week months fits two chips plus "+N more", 78px in 6-week months fits one.
  const chipLimit = weeks > 5 ? 1 : 2;

  return (
    <div class="w-full max-w-[1062px]">
      <div class="overflow-hidden rounded-[16px] border border-divider bg-elevated">
      <div class="grid h-9 grid-cols-7 border-b border-divider bg-panel">
        {days.slice(0, 7).map((d) => (
          <div key={d} class="px-3.5 py-2 text-[13px] font-medium text-secondary">
            <span>{formatWeekday(d)}</span>
          </div>
        ))}
      </div>
      <div class="grid grid-cols-7" style={{ gridTemplateRows: `repeat(${weeks}, minmax(0, 1fr))`, height: '470px' }}>
        {days.map((d) => {
          const k = dateKey(d);
          const list = sortTasks(byDay.get(k) ?? [], 'due');
          const inMonth = new Date(d).getMonth() === first.getMonth();
          const isToday = isSameDay(d, today);
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: drop zone and quick add for pointer users; keyboard users use the visible add button.
            // biome-ignore lint/a11y/useKeyWithClickEvents: see above.
            <div
              key={k}
              class={`group relative min-h-0 overflow-hidden border-r border-b border-divider px-2 py-1.5 transition-colors [&:nth-child(7n)]:border-r-0 ${inMonth ? '' : 'bg-panel/40'} ${overDay === k ? 'bg-accent-soft' : ''} ${pickedDay != null && isSameDay(d, pickedDay) ? 'ring-1 ring-inset ring-accent/50' : ''}`}
              onDragOver={(e) => {
                if (!dnd.dragId) return;
                e.preventDefault();
                if (overDay !== k) setOverDay(k);
              }}
              onDragLeave={() => setOverDay((o) => (o === k ? null : o))}
              onClick={(e) => { if (e.target === e.currentTarget) newTask({ dueAt: d, allDay: true }); }}
              onDrop={(e) => {
                e.preventDefault();
                if (dnd.dragTask) moveToDay(dnd.dragTask, d);
                dnd.setDragId(null);
                setOverDay(null);
              }}
            >
              <div class="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => onPickDay(d)}
                  aria-label={`Open ${formatDateLong(d)}`}
                  class={`inline-flex h-[23px] min-w-[26px] items-center justify-center rounded-[6px] px-1 text-[13px] font-medium tabular-nums hover:bg-hover ${isToday ? 'bg-inverse font-semibold text-on-inverse hover:bg-inverse' : inMonth ? 'text-ink' : 'text-mute opacity-40'}`}
                >
                  {new Date(d).getDate()}
                </button>
                <button
                  type="button"
                  aria-label={`Add task on ${formatDateLong(d)}`}
                  class="inline-flex size-6 items-center justify-center rounded-sm text-mute opacity-0 transition-opacity group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100"
                  onClick={() => newTask({ dueAt: d, allDay: true })}
                >
                  <Icon name="plus" size={13} />
                </button>
              </div>
              {/* Mobile: dots. Larger: chips. */}
              <button type="button" class="mt-1 flex min-h-4 w-full items-start gap-1 text-left min-[900px]:hidden" aria-label={`Show ${list.length} tasks on ${formatDateLong(d)}`} onClick={() => onPickDay(d)}>
                {list.slice(0, 5).map((t) => (
                  <span key={t.id} class="size-1.5 rounded-full" style={{ backgroundColor: categoryColor(t) }} />
                ))}
              </button>
              <ul class="hidden space-y-0.5 min-[900px]:block">
                {list.slice(0, chipLimit).map((t) => (
                  <li key={t.id}>
                    <MonthChip task={t} dnd={dnd} />
                  </li>
                ))}
                {list.length > chipLimit && (
                  <li>
                    <button type="button" data-more-trigger={k} class="block h-3.5 px-1 text-xs leading-[14px] text-secondary hover:text-ink hover:underline" onClick={(e) => { e.stopPropagation(); setMoreDay((current) => current === k ? null : k); }}>
                      +{list.length - chipLimit} more
                    </button>
                  </li>
                )}
              </ul>
              {moreDay === k && <div ref={morePanel} role="dialog" aria-label={`Tasks on ${formatDateLong(d)}`} class="absolute top-8 left-1 z-30 w-[240px] rounded-md border border-divider bg-elevated p-2 shadow-float"><div class="mb-1 flex items-center justify-between px-1"><span class="text-xs font-semibold">{formatDateLong(d)}</span><button type="button" aria-label="Close day tasks" class="text-secondary hover:text-ink" onClick={() => setMoreDay(null)}>×</button></div><ul class="max-h-52 space-y-1 overflow-y-auto">{list.map((task) => <li key={task.id}><MonthChip task={task} dnd={dnd} /></li>)}</ul></div>}
            </div>
          );
        })}
      </div>
      </div>
      {pickedDay != null && <div class="mt-3 min-[900px]:hidden"><MobileDayList day={pickedDay} tasks={tasks} dnd={dnd} /></div>}
    </div>
  );
}
