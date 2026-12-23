import { EntryMark, Warning } from './CalendarEntry';
import type { ComponentChildren } from 'preact';
import { calendarColor, calendarLabel, eventOf } from '../lib/calendar-view';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { MINUTE, formatHour, formatTime, formatWeekday, isSameDay } from '../lib/dates';
import { categoriesById } from '../lib/store';
import { isDone } from '../lib/tasks';
import {
  DAY_MIN,
  HOUR_PX,
  MIN_BLOCK_MIN,
  SNAP_MIN,
  WORK_START_HOUR,
  atMinutes,
  clamp,
  layoutOverlaps,
  minutesInDay,
  minutesToPx,
  pxToMinutes,
  snapMinutes,
  taskSpan,
  timeZoneAbbr,
} from '../lib/time-grid';
import type { Task } from '../lib/types';
import { categoryColorVar, px } from '../ui/primitives';

const GUTTER = 74;
const HEADER_H = 44;
const BLOCK_INSET = 4;
/** Pointer travel before a press becomes a drag. */
const DRAG_SLOP = 4;
/** Touch needs a long press before a block moves, so the grid can still be scrolled by touch. */
const TOUCH_HOLD_MS = 300;

/** An HTML5 drag that started outside the grid (Unscheduled drawer, all-day chips). */
export interface ExternalDrag {
  dragId: string | null;
  setDragId: (id: string | null) => void;
  dragTask: Task | undefined;
}

export interface TimeGridProps {
  /** Local midnights of the days to show, in order. */
  days: number[];
  /** Scheduled tasks; the grid picks the ones that fall on `days`. */
  tasks: Task[];
  external: ExternalDrag;
  /** How many day columns fit in the card at once; the rest scroll sideways. Defaults to all. */
  visibleDays?: number;
  /** IANA zone shown in the corner. Defaults to the browser's. */
  timeZone?: string;
  onPickDay: (day:number)=>void;
  onOpen: (task: Task) => void;
  onMove: (task: Task, start: number) => void;
  onResize: (task: Task, end: number) => void;
  onMoveAllDay: (task: Task, day: number) => void;
  onCreate: (start: number, end: number) => void;
  /** A task dropped from outside the grid at `start`. */
  onDropExternal: (task: Task, start: number) => void;
  renderAllDay: (task: Task) => ComponentChildren;
  /** Draw the rounded card border. Off when the grid sits inside another card (Day view). Defaults to on. */
  framed?: boolean;
  /** Height of the grid in px. Defaults to 508. */
  height?: number;
  /** Optional CSS height class overriding the inline pixel height (e.g. viewport-adaptive desktop grids). */
  heightClass?: string;
  /** Scroll to this block and flash it. Bump `seq` to repeat for the same block. */
  highlight?: { id: string; seq: number } | null;
}

const HIGHLIGHT_MS = 1600;

type Gesture =
  | { kind: 'move'; task: Task; startMs: number; lenMin: number; grabMin: number; day: number; min: number; active: boolean; moved: boolean }
  | { kind: 'resize'; task: Task; startMs: number; day: number; startMin: number; endMin: number; active: boolean }
  | { kind: 'select'; day: number; anchor: number; current: number; active: boolean; touch: boolean };

interface Block {
  task: Task;
  start: number;
  end: number;
  lane: number;
  lanes: number;
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    // Tick on the minute so the line moves when the clock does.
    const first = setTimeout(() => {
      setNow(Date.now());
      interval = setInterval(() => setNow(Date.now()), 60_000);
    }, 60_000 - (Date.now() % 60_000));
    return () => {
      clearTimeout(first);
      if (interval) clearInterval(interval);
    };
  }, []);
  return now;
}

const rangeLabel = (a: number, b: number) => `${formatTime(a)} – ${formatTime(b)}`;

export function TimeGrid(props: TimeGridProps) {
  const { days, tasks, external, visibleDays } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const now = useNow();
  const [gesture, setGestureState] = useState<Gesture | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const setGesture = (g: Gesture | null) => {
    gestureRef.current = g;
    setGestureState(g);
  };
  const suppressClick = useRef(false);
  const [dropGhost, setDropGhost] = useState<{ day: number; min: number } | null>(null);
  const [allDayOver, setAllDayOver] = useState<number | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [colWidth, setColWidth] = useState<number | null>(null);
  const tz = useMemo(() => timeZoneAbbr(props.timeZone, now, typeof navigator === 'undefined' ? [] : navigator.languages), [props.timeZone, now]);

  /* ---- Geometry ---- */

  // In the narrow layout each column is a third of the visible width, so measure it.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !visibleDays || visibleDays >= days.length) {
      setColWidth(null);
      return;
    }
    const measure = () => setColWidth(Math.max(80, (el.clientWidth - GUTTER) / visibleDays));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [visibleDays, days.length]);

  const todayIndex = days.findIndex((d) => isSameDay(d, now));
  const firstDay = days[0];

  // Open on the working day, or on the current time when today is showing.
  // scroll only when the grid opens or moves to another range, not on every clock tick.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const target = todayIndex >= 0 ? minutesToPx(minutesInDay(Date.now(), days[todayIndex] as number)) - el.clientHeight / 3 : minutesToPx(WORK_START_HOUR * 60) - 8;
    el.scrollTop = Math.max(0, target);
  }, [firstDay]);

  // align sideways once the column width is known or the range changes.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || colWidth == null) return;
    el.scrollLeft = Math.max(0, todayIndex) * colWidth;
  }, [colWidth, firstDay]);

  // Bring a requested block into view (a third of the way down) and flash it.
  const [flashId, setFlashId] = useState<string | null>(null);
  const highlight = props.highlight;
  useEffect(() => {
    const el = scroller.current;
    if (!highlight || !el) return;
    const block = el.querySelector<HTMLElement>(`[data-block="${CSS.escape(highlight.id)}"]`);
    if (!block) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const top = el.scrollTop + block.getBoundingClientRect().top - el.getBoundingClientRect().top - (el.clientHeight - HEADER_H) / 3;
    el.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
    block.focus({ preventScroll: true });
    setFocusId(highlight.id);
    setFlashId(highlight.id);
    const t = setTimeout(() => setFlashId(null), HIGHLIGHT_MS);
    return () => clearTimeout(t);
  }, [highlight?.seq]);

  /** The day column and minute under a pointer, unsnapped. */
  const locate = (clientX: number, clientY: number) => {
    const r = body.current?.getBoundingClientRect();
    if (!r) return null;
    const colW = (r.width - GUTTER) / days.length;
    const index = clamp(Math.floor((clientX - r.left - GUTTER) / colW), 0, days.length - 1);
    return { day: days[index] as number, min: clamp(pxToMinutes(clientY - r.top), 0, DAY_MIN) };
  };

  /** Nudge the scroller when a drag nears its edge. */
  const autoScroll = (clientY: number) => {
    const el = scroller.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (clientY < r.top + HEADER_H + 24) el.scrollTop -= 10;
    else if (clientY > r.bottom - 24) el.scrollTop += 10;
  };

  /* ---- Pointer gestures: move, resize, select ---- */

  const begin = (e: PointerEvent, initial: Gesture) => {
    if (e.button !== 0) return;
    const touch = e.pointerType === 'touch';
    const x0 = e.clientX;
    const y0 = e.clientY;
    setGesture(initial);
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    // On touch, a block only moves after a long press; moving earlier means the user is scrolling.
    const holdToMove = touch && initial.kind === 'move';
    if (holdToMove) {
      holdTimer = setTimeout(() => {
        const g = gestureRef.current;
        if (g) setGesture({ ...g, active: true });
        navigator.vibrate?.(10);
      }, TOUCH_HOLD_MS);
    }

    const onTouchMove = (ev: TouchEvent) => {
      if (gestureRef.current?.active) ev.preventDefault();
    };
    const onMove = (ev: PointerEvent) => {
      const g = gestureRef.current;
      if (!g) return;
      const far = Math.hypot(ev.clientX - x0, ev.clientY - y0) > DRAG_SLOP * (touch ? 2 : 1);
      if (!g.active) {
        if (!far) return;
        // Touch: a drag on empty space or before the hold is a scroll, so give up.
        if (holdToMove || (touch && g.kind === 'select')) return end(false);
      }
      const at = locate(ev.clientX, ev.clientY);
      if (!at) return;
      autoScroll(ev.clientY);
      if (g.kind === 'move') {
        const min = clamp(snapMinutes(at.min - g.grabMin), 0, DAY_MIN - SNAP_MIN);
        setGesture({ ...g, active: true, moved: true, day: at.day, min });
      } else if (g.kind === 'resize') {
        const endMin = clamp(snapMinutes(at.min), g.startMin + MIN_BLOCK_MIN, DAY_MIN);
        setGesture({ ...g, active: true, endMin });
      } else {
        setGesture({ ...g, active: true, current: snapMinutes(at.min) });
      }
    };
    const onUp = (ev: PointerEvent) => end(true, ev);
    const onCancel = () => end(false);

    function end(commitIt: boolean, ev?: PointerEvent) {
      clearTimeout(holdTimer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('touchmove', onTouchMove);
      const g = gestureRef.current;
      setGesture(null);
      if (!g || !commitIt) return;
      if (g.kind === 'select') {
        if (!g.active) return props.onCreate(atMinutes(g.day, g.anchor), atMinutes(g.day, Math.min(DAY_MIN, g.anchor + 60)));
        const lo = Math.min(g.anchor, g.current);
        const hi = Math.max(g.anchor + SNAP_MIN, g.current);
        return props.onCreate(atMinutes(g.day, lo), atMinutes(g.day, hi));
      }
      if (!g.active) return; // A plain click; the button's click handler opens the task.
      suppressClick.current = true;
      setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      if (g.kind === 'resize') {
        const endMs = atMinutes(g.day, g.endMin);
        const span = taskSpan(g.task);
        if (span && endMs !== span.end) props.onResize(g.task, endMs);
        return;
      }
      if (!g.moved) return;
      // Dropped on the all-day row?
      const allDay = ev && (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-allday-day]');
      if (allDay) return props.onMoveAllDay(g.task, Number(allDay.dataset.alldayDay));
      const start = atMinutes(g.day, g.min);
      if (start !== g.startMs) props.onMove(g.task, start);
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    if (touch) window.addEventListener('touchmove', onTouchMove, { passive: false });
  };

  const startMove = (e: PointerEvent, b: Block, day: number) => {
    const at = locate(e.clientX, e.clientY);
    if (!at) return;
    // A block that began before this day starts at a negative minute.
    const startMin = b.start < day ? (b.start - day) / MINUTE : minutesInDay(b.start, day);
    const lenMin = Math.round((b.end - b.start) / MINUTE);
    begin(e, { kind: 'move', task: b.task, startMs: b.start, lenMin, grabMin: at.min - startMin, day, min: startMin, active: false, moved: false });
  };

  const startResize = (e: PointerEvent, b: Block, day: number) => {
    e.stopPropagation();
    e.preventDefault();
    // A block that began on an earlier day resizes from this day's midnight.
    const startMin = b.start < day ? 0 : minutesInDay(b.start, day);
    begin(e, { kind: 'resize', task: b.task, startMs: b.start, day, startMin, endMin: minutesInDay(b.end, day), active: true });
  };

  const startSelect = (e: PointerEvent, day: number) => {
    if (e.target !== e.currentTarget) return;
    const at = locate(e.clientX, e.clientY);
    if (!at) return;
    if (e.pointerType !== 'touch') e.preventDefault();
    const anchor = clamp(snapMinutes(at.min, 'floor'), 0, DAY_MIN - SNAP_MIN);
    begin(e, { kind: 'select', day, anchor, current: anchor + SNAP_MIN, active: false, touch: e.pointerType === 'touch' });
  };

  /* ---- Layout ---- */

  const timed = tasks.filter((t) => !t.allDay);
  const columns = days.map((day) => {
    const dayEnd = atMinutes(day, DAY_MIN);
    const items = timed.flatMap((task) => {
      const s = taskSpan(task);
      return s && s.end > day && s.start < dayEnd ? [{ item: task, ...s }] : [];
    });
    return layoutOverlaps(items).map((p) => ({ task: p.item, start: p.start, end: p.end, lane: p.lane, lanes: p.lanes }));
  });
  const allDay = days.map((d) => tasks.filter((t) => t.allDay && t.dueAt != null && isSameDay(t.dueAt, d)));
  const showAllDay = allDay.some((l) => l.length > 0) || external.dragId != null || (gesture?.kind === 'move' && gesture.active);

  /* ---- Keyboard: arrows move focus between blocks, Enter opens ---- */

  const ordered = columns.map((col) => [...col].sort((a, b) => a.start - b.start || a.lane - b.lane));
  const firstBlockId = ordered.flat()[0]?.task.id ?? null;
  const tabStop = focusId && ordered.some((c) => c.some((b) => b.task.id === focusId)) ? focusId : firstBlockId;
  const focusBlock = (id: string) => {
    setFocusId(id);
    scroller.current?.querySelector<HTMLElement>(`[data-block="${CSS.escape(id)}"]`)?.focus();
  };
  const onBlockKey = (e: KeyboardEvent, col: number, row: number) => {
    const list = ordered[col] ?? [];
    let next: Block | undefined;
    if (e.key === 'ArrowDown') next = list[row + 1];
    else if (e.key === 'ArrowUp') next = list[row - 1];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const here = list[row];
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      for (let c = col + dir; c >= 0 && c < ordered.length && here; c += dir) {
        const other = ordered[c] ?? [];
        if (!other.length) continue;
        const hereMin = minutesInDay(here.start, days[col] as number);
        next = other.reduce((best, b) => (Math.abs(minutesInDay(b.start, days[c] as number) - hereMin) < Math.abs(minutesInDay(best.start, days[c] as number) - hereMin) ? b : best));
        break;
      }
    } else return;
    e.preventDefault();
    if (next) focusBlock(next.task.id);
  };

  /* ---- Render ---- */

  const narrow = colWidth != null;
  const template = `${GUTTER}px repeat(${days.length}, ${narrow ? px(colWidth) : 'minmax(0, 1fr)'})`;
  const innerWidth = narrow ? px(GUTTER + days.length * colWidth) : '100%';
  const dragGhost = external.dragTask;
  const ghostSpan = dragGhost ? taskSpan(dragGhost) : null;
  const ghostLen = ghostSpan ? Math.round((ghostSpan.end - ghostSpan.start) / MINUTE) : (dragGhost?.estimateMin ?? 60);

  return (
    <div
      class={`relative w-full overflow-hidden bg-elevated ${props.framed === false ? '' : 'rounded-[16px] border border-divider'} ${props.heightClass ?? ''}`}
      style={props.heightClass ? undefined : { height: px(props.height ?? 508) }}
    >
      <div ref={scroller} class="size-full overflow-auto overscroll-contain" style={narrow ? { scrollSnapType: 'x mandatory', scrollPaddingLeft: px(GUTTER) } : undefined}>
        <div style={{ width: innerWidth }}>
          {/* Header and all-day row stay in the scroller so columns always line up. */}
          <div class="sticky top-0 z-30 bg-panel">
            <div class="grid border-b border-divider" style={{ gridTemplateColumns: template, height: px(HEADER_H) }}>
              <div class="sticky left-0 z-10 flex items-center justify-end bg-panel pr-3 text-xs text-secondary" title={`Times in ${props.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone}`}>
                {tz}
              </div>
              {days.map((d, i) => (
                <div key={d} class={`flex min-w-0 items-center border-l border-divider px-3 text-sm font-semibold tabular-nums ${i === todayIndex ? 'bg-accent-soft/70 text-accent' : 'text-secondary'}`} style={{ scrollSnapAlign: narrow ? 'start' : undefined }}>
                  <button type="button" class="h-full w-full truncate text-left hover:underline" onClick={()=>props.onPickDay(d)}>
                    {formatWeekday(d, days.length === 1 ? 'long' : 'short')} {new Date(d).getDate()}
                  </button>
                  {i === todayIndex && <span class="sr-only">, today</span>}
                </div>
              ))}
            </div>
            {showAllDay && (
              <div class="grid border-b border-divider bg-elevated" style={{ gridTemplateColumns: template }}>
                <div class="sticky left-0 z-10 flex items-center justify-end bg-elevated pr-3 text-[11px] text-mute">All day</div>
                {days.map((d, i) => (
                  // biome-ignore lint/a11y/noStaticElementInteractions: drop zone for pointer drags; keyboard users set all-day in the task editor.
                  <div
                    key={d}
                    data-allday-day={d}
                    class={`min-h-8 min-w-0 space-y-0.5 border-l border-divider p-1 ${allDayOver === d ? 'bg-accent-soft' : ''}`}
                    onDragOver={(e) => {
                      if (!external.dragId) return;
                      e.preventDefault();
                      setAllDayOver(d);
                    }}
                    onDragLeave={() => setAllDayOver(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (external.dragTask) props.onMoveAllDay(external.dragTask, d);
                      external.setDragId(null);
                      setAllDayOver(null);
                    }}
                  >
                    {allDay[i]?.map((t) => <div key={t.id}>{props.renderAllDay(t)}</div>)}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Hours */}
          <div ref={body} class="relative grid" style={{ gridTemplateColumns: template, height: px(24 * HOUR_PX) }}>
            <div class="sticky left-0 z-20 bg-elevated" aria-hidden="true">
              {Array.from({ length: 23 }, (_, i) => i + 1).map((h) => (
                <span key={h} class="absolute right-3 -translate-y-1/2 text-xs whitespace-nowrap text-secondary tabular-nums" style={{ top: px(h * HOUR_PX) }}>
                  {formatHour(h)}
                </span>
              ))}
            </div>
            {days.map((day, col) => {
              const isToday = col === todayIndex;
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: drag-to-select and drop zone are pointer shortcuts; keyboard users add tasks with New Task.
                <div
                  key={day}
                  data-day={day}
                  class={`relative min-w-0 border-l border-divider select-none ${isToday ? 'bg-hover/50' : ''}`}
                  style={{ backgroundImage: `repeating-linear-gradient(to bottom, var(--divider) 0 1px, transparent 1px ${px(HOUR_PX)})` }}
                  onPointerDown={(e) => startSelect(e, day)}
                  onDragOver={(e) => {
                    if (!external.dragId) return;
                    e.preventDefault();
                    const at = locate(e.clientX, e.clientY);
                    if (!at) return;
                    autoScroll(e.clientY);
                    const min = clamp(snapMinutes(at.min), 0, DAY_MIN - SNAP_MIN);
                    if (dropGhost?.day !== day || dropGhost.min !== min) setDropGhost({ day, min });
                  }}
                  onDragLeave={(e) => {
                    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setDropGhost(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const at = locate(e.clientX, e.clientY);
                    if (at && external.dragTask) props.onDropExternal(external.dragTask, atMinutes(day, clamp(snapMinutes(at.min), 0, DAY_MIN - SNAP_MIN)));
                    external.setDragId(null);
                    setDropGhost(null);
                  }}
                >
                  {columns[col]?.map((b) => {
                    const row = ordered[col]?.findIndex((x) => x.task.id === b.task.id) ?? 0;
                    const moving = gesture?.kind !== 'select' && gesture?.active && gesture.task.id === b.task.id;
                    const resizing = moving && gesture?.kind === 'resize' && gesture.day === day;
                    const top = minutesToPx(minutesInDay(b.start, day));
                    const bottom = resizing ? minutesToPx(gesture.endMin) : minutesToPx(minutesInDay(b.end, day));
                    return (
                      <EventBlock
                        key={b.task.id}
                        block={b}
                        top={top}
                        height={bottom - top}
                        dimmed={!!moving && !resizing}
                        wide={days.length === 1}
                        flash={flashId === b.task.id}
                        tabIndex={tabStop === b.task.id ? 0 : -1}
                        onPointerDown={(e) => { if (!eventOf(b.task)) startMove(e, b, day); }}
                        onResizeStart={(e) => startResize(e, b, day)}
                        onFocus={() => setFocusId(b.task.id)}
                        onKeyDown={(e) => onBlockKey(e, col, row)}
                        onClick={(event) => {
                          // Keyboard activation produces a click with no pointer click count.
                          if (event.detail !== 0 && suppressClick.current) return;
                          props.onOpen(b.task);
                        }}
                      />
                    );
                  })}

                  {/* Preview of a block being moved */}
                  {gesture?.kind === 'move' && gesture.active && gesture.day === day && (
                    <GhostBlock top={minutesToPx(gesture.min)} height={minutesToPx(gesture.lenMin)} color={categoryColorVar(categoriesById.value.get(gesture.task.categoryId ?? ''))} title={gesture.task.title} label={formatTime(atMinutes(day, gesture.min))} />
                  )}
                  {/* Selection */}
                  {gesture?.kind === 'select' && gesture.active && gesture.day === day && (() => {
                    const lo = Math.min(gesture.anchor, gesture.current);
                    const hi = Math.max(gesture.anchor + SNAP_MIN, gesture.current);
                    return <GhostBlock top={minutesToPx(lo)} height={minutesToPx(hi - lo)} title="New task" label={rangeLabel(atMinutes(day, lo), atMinutes(day, hi))} />;
                  })()}
                  {/* Drop target for a task dragged in from outside */}
                  {dropGhost?.day === day && dragGhost && (
                    <GhostBlock top={minutesToPx(dropGhost.min)} height={minutesToPx(ghostLen)} color={categoryColorVar(categoriesById.value.get(dragGhost.categoryId ?? ''))} title={dragGhost.title} label={formatTime(atMinutes(day, dropGhost.min))} />
                  )}

                  {isToday && (
                    <div class="pointer-events-none absolute inset-x-0 z-[15] h-0.5 -translate-y-1/2 bg-accent" style={{ top: px(minutesToPx(minutesInDay(now, day))) }} aria-hidden="true">
                      <span class="absolute top-1/2 -left-1 size-2 -translate-y-1/2 rounded-full bg-accent" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function blockStyle(top: number, height: number, lane: number, lanes: number, color: string) {
  const gap = lanes > 1 ? 2 : 0;
  return {
    top: px(top + 1),
    height: px(Math.max(16, height - 2)),
    left: `calc(${BLOCK_INSET}px + (100% - ${BLOCK_INSET * 2}px) * ${lane / lanes})`,
    width: `calc((100% - ${BLOCK_INSET * 2}px) / ${lanes} - ${gap}px)`,
    borderLeftColor: color,
    backgroundColor: `color-mix(in srgb, ${color} 10%, var(--elevated))`,
  };
}

interface EventBlockProps {
  block: Block;
  top: number;
  height: number;
  dimmed: boolean;
  /** Single-day layout: title on the left, time range on the right. */
  wide: boolean;
  /** Briefly ring the block after the agenda points at it. */
  flash: boolean;
  tabIndex: number;
  onPointerDown: (e: PointerEvent) => void;
  onResizeStart: (e: PointerEvent) => void;
  onFocus: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onClick: (event: MouseEvent) => void;
}

function EventBlock({ block, top, height, dimmed, wide: wideProp, flash, tabIndex, onPointerDown, onResizeStart, onFocus, onKeyDown, onClick }: EventBlockProps) {
  const { task, start, end, lane, lanes } = block;
  const external = eventOf(task);
  const color = calendarColor(task);
  const tall = height >= 34;
  const label = calendarLabel(task);
  const done = isDone(task);
  const style = external
    ? { ...blockStyle(top, height, lane, lanes, color), borderColor: `color-mix(in srgb, ${color} 28%, transparent)`, borderLeftColor: color }
    : blockStyle(top, height, lane, lanes, color);
  return (
    <div
      data-external={external ? '' : undefined}
      style={style}
      class={`absolute z-[5] overflow-hidden rounded-[6px] ${external ? 'border ' : ''}border-l-[3px] select-none hover:z-20 focus-within:z-20 focus-within:ring-2 focus-within:ring-accent ${dimmed ? 'opacity-40' : ''} ${done ? 'opacity-60' : ''} ${flash ? 'z-20 ring-2 ring-accent' : ''}`}
    >
      <span class={`absolute left-1 z-10 flex min-h-4 items-center ${tall ? 'top-1' : 'top-0.5'}`}><EntryMark task={task} /></span>
      <button type="button" data-block={task.id} tabIndex={tabIndex}
        aria-label={`${task.title}, ${formatWeekday(start, 'long')} ${rangeLabel(start, end)}, ${label}${done ? ', done' : ''}`}
        title={`${label} · ${task.title} · ${rangeLabel(start, end)}`}
        class={`flex h-full w-full min-w-0 flex-col py-0.5 pr-1.5 pl-6 text-left ${flash ? 'ring-accent ' : ''}${external ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'}`}
        onPointerDown={onPointerDown} onFocus={onFocus} onKeyDown={onKeyDown} onClick={onClick}>
        {tall && <span class="flex w-full justify-between gap-1 text-[11px] leading-[14px] text-secondary"><span class="truncate font-medium">{label}</span><span class="shrink-0 tabular-nums">{wideProp && lanes === 1 ? rangeLabel(start, end) : formatTime(start)}</span></span>}
        <span class={`w-full text-xs leading-4 font-semibold text-ink [overflow-wrap:anywhere] ${!tall ? 'truncate ' : ''}${done ? 'line-through' : ''}`}><Warning task={task} />{!tall && <span class="text-[10px] font-medium text-secondary">{label} · </span>}{task.title}</span>
        {!external && <span aria-hidden="true" class="absolute inset-x-0 bottom-0 h-1 cursor-ns-resize touch-none" onPointerDown={onResizeStart} />}
      </button>
    </div>
  );
}

function GhostBlock({ top, height, title, label, color = 'var(--accent)' }: { top: number; height: number; title: string; label: string; color?: string }) {
  const h = Math.max(16, height - 2);
  return (
    <div class="pointer-events-none absolute z-[25] flex flex-col overflow-hidden rounded-[6px] border border-l-[3px] border-dashed py-0.5 pr-1.5 pl-2 shadow-float" style={{ ...blockStyle(top, height, 0, 1, color), borderColor: color }} aria-hidden="true">
      <span class="truncate text-xs leading-4 font-semibold text-ink">{title}</span>
      {h >= 30 && <span class="text-[11px] leading-[15px] text-secondary tabular-nums">{label}</span>}
    </div>
  );
}
