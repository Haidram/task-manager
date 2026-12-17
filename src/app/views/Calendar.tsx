import { useEffect, useRef, useState } from 'preact/hooks';
import {
  DAY,
  HOUR,
  MINUTE,
  addDays,
  addMonths,
  dateKey,
  formatDate,
  formatDateLong,
  formatHour,
  formatMonthYear,
  formatTime,
  formatWeekday,
  fromDateKey,
  isSameDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from '../lib/dates';
import { commit, liveTasks, state, truncate } from '../lib/store';
import { isDone, isOverdue, sortTasks } from '../lib/tasks';
import type { Task } from '../lib/types';
import { getParam, newTask, openTask, setParams } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, CATEGORY_DOT, IconButton, Segmented, px } from '../ui/primitives';

type View = 'day' | 'week' | 'month';
const HOUR_PX = 48;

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

function span(t: Task): { start: number; end: number } | null {
  const start = t.startAt ?? t.dueAt;
  if (start == null) return null;
  const end = t.startAt != null && t.dueAt != null && t.dueAt > t.startAt ? t.dueAt : start + (t.estimateMin ?? 30) * MINUTE;
  return { start, end: Math.max(end, start + 20 * MINUTE) };
}

export function Calendar() {
  const s = state.value;
  const initialView = (getParam('view') as View) || (typeof window !== 'undefined' && window.innerWidth < 768 ? 'day' : 'week');
  const [view, setViewState] = useState<View>(['day', 'week', 'month'].includes(initialView) ? initialView : 'week');
  const [cursor, setCursorState] = useState<number>(() => {
    const p = getParam('date');
    return p ? fromDateKey(p).getTime() : startOfDay(Date.now()).getTime();
  });
  const [dragId, setDragId] = useState<string | null>(null);

  const setView = (v: View) => {
    setViewState(v);
    setParams({ view: v });
  };
  const setCursor = (t: number) => {
    setCursorState(t);
    setParams({ date: dateKey(t) });
  };
  const step = (dir: 1 | -1) => {
    if (view === 'day') setCursor(addDays(cursor, dir).getTime());
    else if (view === 'week') setCursor(addDays(cursor, 7 * dir).getTime());
    else setCursor(addMonths(startOfMonth(cursor), dir).getTime());
  };

  const tasks = liveTasks.value;
  const scheduled = tasks.filter((t) => t.dueAt != null || t.startAt != null);
  const unscheduled = sortTasks(
    tasks.filter((t) => t.dueAt == null && t.startAt == null && !isDone(t)),
    'priority',
  );
  const dragTask = dragId ? tasks.find((t) => t.id === dragId) : undefined;

  const weekStart = startOfWeek(cursor, s.settings.weekStart);
  const title =
    view === 'month'
      ? formatMonthYear(cursor)
      : view === 'day'
        ? formatDateLong(cursor)
        : `${formatDate(weekStart.getTime())} – ${formatDate(addDays(weekStart, 6).getTime())}, ${addDays(weekStart, 6).getFullYear()}`;

  const dnd = { dragId, setDragId, dragTask };

  return (
    <div>
      <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <h1 class="text-2xl font-semibold tracking-[-0.04em] sm:text-[28px]">Calendar</h1>
        </div>
        <Segmented
          label="Calendar view"
          value={view}
          onChange={setView}
          options={[
            { value: 'day', label: 'Day' },
            { value: 'week', label: 'Week' },
            { value: 'month', label: 'Month' },
          ]}
        />
      </div>

      <div class="mb-3 flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setCursor(startOfDay(Date.now()).getTime())}>
          Today
        </Button>
        <div class="flex">
          <IconButton icon="chevronLeft" size="sm" label={`Previous ${view}`} onClick={() => step(-1)} />
          <IconButton icon="chevronRight" size="sm" label={`Next ${view}`} onClick={() => step(1)} />
        </div>
        <h2 class="text-base font-semibold tracking-tight" aria-live="polite">
          {title}
        </h2>
        <p class="ml-auto hidden text-xs text-mute md:block">Drag tasks to reschedule. Click an empty slot to add.</p>
      </div>

      <div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
        <div class="min-w-0 overflow-hidden rounded-md border border-divider bg-surface">
          {view === 'month' ? (
            <MonthGrid cursor={cursor} tasks={scheduled} weekStart={s.settings.weekStart} dnd={dnd} onPickDay={(d) => { setCursor(d); setView('day'); }} />
          ) : (
            <TimeGrid days={view === 'day' ? [startOfDay(cursor).getTime()] : Array.from({ length: 7 }, (_, i) => addDays(weekStart, i).getTime())} tasks={scheduled} dnd={dnd} />
          )}
        </div>
        <aside
          aria-labelledby="unscheduled-title"
          class="rounded-md border border-divider bg-panel"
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
          <div class="flex items-center justify-between border-b border-divider px-3 py-2.5">
            <h2 id="unscheduled-title" class="text-sm font-semibold">
              Unscheduled <span class="font-normal text-mute tabular-nums">({unscheduled.length})</span>
            </h2>
          </div>
          {unscheduled.length === 0 ? (
            <p class="px-3 py-6 text-center text-sm text-mute">Every open task has a date.</p>
          ) : (
            <ul class="max-h-[480px] space-y-1 overflow-y-auto p-2">
              {unscheduled.slice(0, 40).map((t) => (
                <li key={t.id}>
                  <Chip task={t} dnd={dnd} />
                </li>
              ))}
            </ul>
          )}
          <p class="border-t border-divider px-3 py-2 text-xs text-mute">Drag onto the calendar to schedule, or drop a scheduled task here to clear its date.</p>
        </aside>
      </div>
    </div>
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

/* ---------------- Month ---------------- */

function MonthGrid({ cursor, tasks, weekStart, dnd, onPickDay }: { cursor: number; tasks: Task[]; weekStart: 0 | 1; dnd: Dnd; onPickDay: (d: number) => void }) {
  const first = startOfMonth(cursor);
  const gridStart = startOfWeek(first, weekStart);
  const weeks = Math.ceil(((first.getTime() - gridStart.getTime()) / DAY + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i).getTime());
  const [overDay, setOverDay] = useState<string | null>(null);
  const byDay = new Map<string, Task[]>();
  for (const t of tasks) {
    const a = t.startAt ?? t.dueAt;
    if (a == null) continue;
    const k = dateKey(a);
    byDay.set(k, [...(byDay.get(k) ?? []), t]);
  }
  const today = Date.now();

  return (
    <div>
      <div class="grid grid-cols-7 border-b border-divider bg-panel">
        {days.slice(0, 7).map((d) => (
          <div key={d} class="px-2 py-1.5 text-xs font-medium text-secondary">
            <span class="hidden sm:inline">{formatWeekday(d)}</span>
            <span class="sm:hidden">{formatWeekday(d, 'narrow')}</span>
          </div>
        ))}
      </div>
      <div class="grid grid-cols-7">
        {days.map((d) => {
          const k = dateKey(d);
          const list = sortTasks(byDay.get(k) ?? [], 'due');
          const inMonth = new Date(d).getMonth() === first.getMonth();
          const isToday = isSameDay(d, today);
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: drop zone for mouse drag; keyboard users reschedule via the task editor.
            <div
              key={k}
              class={`group relative min-h-20 border-r border-b border-divider p-1 transition-colors sm:min-h-28 [&:nth-child(7n)]:border-r-0 ${inMonth ? '' : 'bg-panel/60'} ${overDay === k ? 'bg-accent-soft' : ''}`}
              onDragOver={(e) => {
                if (!dnd.dragId) return;
                e.preventDefault();
                if (overDay !== k) setOverDay(k);
              }}
              onDragLeave={() => setOverDay((o) => (o === k ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                if (dnd.dragTask) moveToDay(dnd.dragTask, d);
                dnd.setDragId(null);
                setOverDay(null);
              }}
            >
              <div class="mb-1 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => onPickDay(d)}
                  aria-label={`Open ${formatDateLong(d)}`}
                  class={`inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums hover:bg-hover ${isToday ? 'bg-inverse font-semibold text-on-inverse hover:bg-inverse' : inMonth ? 'text-ink' : 'text-mute'}`}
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
              <div class="flex flex-wrap gap-0.5 sm:hidden" aria-hidden="true">
                {list.slice(0, 4).map((t) => (
                  <span key={t.id} class={`size-1.5 rounded-full ${isDone(t) ? 'bg-mute' : 'bg-ink'}`} />
                ))}
              </div>
              <span class="sr-only sm:hidden">{list.length} tasks</span>
              <ul class="hidden space-y-0.5 sm:block">
                {list.slice(0, 3).map((t) => (
                  <li key={t.id}>
                    <Chip task={t} dnd={dnd} compact />
                  </li>
                ))}
                {list.length > 3 && (
                  <li>
                    <button type="button" class="px-1 text-[11px] text-secondary hover:text-ink hover:underline" onClick={() => onPickDay(d)}>
                      +{list.length - 3} more
                    </button>
                  </li>
                )}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------------- Day / week time grid ---------------- */

function layoutDay(items: { task: Task; start: number; end: number }[]) {
  // Greedy lanes for overlapping events.
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const lanes: number[] = [];
  const placed = sorted.map((it) => {
    let lane = lanes.findIndex((end) => end <= it.start);
    if (lane === -1) {
      lane = lanes.length;
      lanes.push(it.end);
    } else lanes[lane] = it.end;
    return { ...it, lane };
  });
  return placed.map((p) => ({ ...p, lanes: Math.max(1, lanes.length) }));
}

function TimeGrid({ days, tasks, dnd }: { days: number[]; tasks: Task[]; dnd: Dnd }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now());
  const [ghost, setGhost] = useState<{ day: number; minutes: number } | null>(null);
  const [overAllDay, setOverAllDay] = useState<number | null>(null);

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 7 * HOUR_PX - 12;
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const cols = `56px repeat(${days.length}, minmax(0, 1fr))`;
  const minutesFromEvent = (e: DragEvent | MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const m = ((e.clientY - r.top) / HOUR_PX) * 60;
    return Math.max(0, Math.min(23 * 60 + 45, Math.round(m / 15) * 15));
  };

  return (
    <div ref={scroller} class="relative max-h-[calc(100dvh-210px)] min-h-[500px] overflow-auto overscroll-contain">
      <div class={days.length > 1 ? 'min-w-[600px]' : undefined}>
        {/* Keep header and all-day row in the same scroll container so scrollbar width never offsets columns. */}
        <div class="sticky top-0 z-30 bg-surface">
          {/* Header */}
          <div class="grid border-b border-divider bg-panel" style={{ gridTemplateColumns: cols }}>
            <div />
            {days.map((d) => (
              <div key={d} class="min-w-0 border-l border-divider px-2 py-1.5 text-center">
                <span class="block text-[11px] text-secondary uppercase">{formatWeekday(d)}</span>
                <span class={`mt-0.5 inline-flex size-7 items-center justify-center rounded-full text-sm tabular-nums ${isSameDay(d, now) ? 'bg-inverse font-semibold text-on-inverse' : ''}`}>
                  {new Date(d).getDate()}
                </span>
              </div>
            ))}
          </div>
          {/* All-day row */}
          <div class="grid border-b border-divider bg-surface" style={{ gridTemplateColumns: cols }}>
            <div class="flex items-center justify-end py-1.5 pr-2 pl-1 text-right text-[10px] leading-tight text-mute">All day</div>
            {days.map((d) => {
              const list = tasks.filter((t) => t.allDay && t.dueAt != null && isSameDay(t.dueAt, d));
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: drop zone for mouse drag; keyboard users reschedule via the task editor.
                <div
                  key={d}
                  class={`min-h-9 min-w-0 space-y-0.5 border-l border-divider p-1 ${overAllDay === d ? 'bg-accent-soft' : ''}`}
                  onDragOver={(e) => {
                    if (!dnd.dragId) return;
                    e.preventDefault();
                    setOverAllDay(d);
                  }}
                  onDragLeave={() => setOverAllDay(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dnd.dragTask) moveTaskTo(dnd.dragTask, d, true);
                    dnd.setDragId(null);
                    setOverAllDay(null);
                  }}
                >
                  {list.map((t) => (
                    <Chip key={t.id} task={t} dnd={dnd} compact />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
        {/* Hours */}
        <div class="grid" style={{ gridTemplateColumns: cols, height: px(24 * HOUR_PX) }}>
          <div class="relative">
            {Array.from({ length: 24 }, (_, h) => (
              <span key={h} class="absolute right-2 -translate-y-1/2 text-[10px] text-mute tabular-nums" style={{ top: px(h * HOUR_PX) }}>
                {h === 0 ? '' : formatHour(h)}
              </span>
            ))}
          </div>
          {days.map((d) => {
            const items = tasks
              .filter((t) => !t.allDay)
              .map((t) => ({ task: t, ...(span(t) ?? { start: 0, end: 0 }) }))
              .filter((it) => it.end > d && it.start < d + DAY);
            const placed = layoutDay(items);
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: click-to-create and drop zone are mouse shortcuts; keyboard users use New Task and the task editor.
              // biome-ignore lint/a11y/useKeyWithClickEvents: see above.
              <div
                key={d}
                class="relative min-w-0 border-l border-divider bg-[repeating-linear-gradient(to_bottom,transparent_0,transparent_47px,var(--divider)_47px,var(--divider)_48px)]"
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  const m = minutesFromEvent(e);
                  const start = d + m * MINUTE;
                  newTask({ startAt: start, dueAt: start + HOUR, allDay: false });
                }}
                onDragOver={(e) => {
                  if (!dnd.dragId) return;
                  e.preventDefault();
                  const m = minutesFromEvent(e);
                  if (ghost?.day !== d || ghost.minutes !== m) setGhost({ day: d, minutes: m });
                }}
                onDragLeave={(e) => {
                  if (e.target === e.currentTarget) setGhost(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const m = minutesFromEvent(e);
                  if (dnd.dragTask) moveTaskTo(dnd.dragTask, d + m * MINUTE, false);
                  dnd.setDragId(null);
                  setGhost(null);
                }}
              >
                {isSameDay(d, now) && (
                  <div class="pointer-events-none absolute right-0 left-0 z-10 h-px bg-danger" style={{ top: px(((now - d) / HOUR) * HOUR_PX) }} aria-hidden="true">
                    <span class="absolute -top-1 -left-1 size-2 rounded-full bg-danger" />
                  </div>
                )}
                {ghost?.day === d && (
                  <div class="pointer-events-none absolute right-1 left-1 z-10 rounded-[4px] border border-dashed border-accent bg-accent-soft/70 px-1.5 text-[11px] text-accent" style={{ top: px((ghost.minutes / 60) * HOUR_PX), height: px(HOUR_PX / 2) }}>
                    {formatTime(d + ghost.minutes * MINUTE)}
                  </div>
                )}
                {placed.map(({ task, start, end, lane, lanes }) => {
                  const top = Math.max(0, ((start - d) / HOUR) * HOUR_PX);
                  const bottom = Math.min(24 * HOUR_PX, ((end - d) / HOUR) * HOUR_PX);
                  const cat = task.categoryId ? state.value.categories.find((c) => c.id === task.categoryId) : null;
                  return (
                    <button
                      key={task.id}
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        dnd.setDragId(task.id);
                        e.dataTransfer?.setData('text/plain', task.id);
                      }}
                      onDragEnd={() => {
                        dnd.setDragId(null);
                        setGhost(null);
                      }}
                      onClick={() => openTask(task.id)}
                      class={`absolute z-[5] flex cursor-grab flex-col overflow-hidden rounded-[4px] border px-1.5 py-0.5 text-left text-[11px] leading-tight shadow-[0_1px_1px_rgb(0_0_0/0.04)] transition-opacity hover:z-20 hover:shadow-float active:cursor-grabbing ${
                        isOverdue(task) ? 'border-danger/40 bg-danger-soft' : isDone(task) ? 'border-divider bg-panel text-mute' : 'border-divider bg-elevated'
                      } ${dnd.dragId === task.id ? 'opacity-40' : ''}`}
                      style={{ top: px(top), height: px(Math.max(20, bottom - top - 2)), left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }}
                      title={`${task.title} · ${formatTime(start)}`}
                    >
                      <span class="flex items-center gap-1 font-medium">
                        <span class={`size-1.5 shrink-0 rounded-full ${cat ? CATEGORY_DOT[cat.color] : 'bg-mute'}`} aria-hidden="true" />
                        <span class={`truncate ${isDone(task) ? 'line-through' : ''}`}>{task.title}</span>
                      </span>
                      {bottom - top > 30 && <span class="text-mute tabular-nums">{formatTime(start)}</span>}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
