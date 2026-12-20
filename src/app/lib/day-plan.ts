import { dateKey, endOfDay, startOfDay } from './dates';
import type { Priority, Task } from './types';

export interface DayPlanEvent {
  id: string;
  title: string;
  startAt: number;
  endAt: number;
  categoryId: string | null;
}

export interface DayPlanBlock {
  id: string;
  kind: 'task' | 'event';
  title: string;
  startAt: number | null;
  endAt: number | null;
  durationMin: number;
  categoryId: string | null;
  priority?: Priority;
  dueAt?: number | null;
  allDay?: boolean;
  mightBeLate?: boolean;
  taskId?: string;
}

export interface DayPlan {
  blocks: DayPlanBlock[];
  unscheduled: DayPlanBlock[];
  startAt: number;
  endAt: number;
}

export interface DayPlanSettings {
  endOfDayHour?: number;
  preservePlannedTimes?: boolean;
}

const STEP_MIN = 15;
const MINUTE = 60_000;
const PRIORITY_ORDER: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/** Schedule today's tasks around fixed events. This function is deterministic and does not mutate inputs. */
export function suggestDayPlan(
  tasks: readonly Task[],
  events: readonly DayPlanEvent[],
  now: number,
  settings: DayPlanSettings = {},
  regenerate = false,
): DayPlan {
  const dayStart = startOfDay(now).getTime();
  const dayEnd = new Date(dayStart);
  dayEnd.setHours(settings.endOfDayHour ?? 18, 0, 0, 0);
  const startAt = Math.ceil(now / (STEP_MIN * MINUTE)) * STEP_MIN * MINUTE;
  const endAt = dayEnd.getTime();
  const fixed = events
    .filter((event) => dateKey(event.startAt) === dateKey(now) && event.endAt > startAt && event.startAt < endAt)
    .map((event): DayPlanBlock => ({
      id: `event:${event.id}`,
      kind: 'event',
      title: event.title,
      startAt: event.startAt,
      endAt: event.endAt,
      durationMin: Math.max(0, Math.round((event.endAt - event.startAt) / MINUTE)),
      categoryId: event.categoryId,
    }));

  const ordered = tasks.filter((task) => task.status !== 'done' && task.deletedAt == null && task.type !== 'perpetual').slice();
  const dueFirst = (a: Task, b: Task) => {
    const due = dueTime(a) - dueTime(b);
    const priority = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
    return due || priority || a.id.localeCompare(b.id);
  };
  const priorityFirst = (a: Task, b: Task) => {
    const priority = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
    const due = dueTime(a) - dueTime(b);
    return priority || due || b.id.localeCompare(a.id);
  };
  const baselineOrder = [...ordered].sort(dueFirst).map((task) => task.id).join('|');
  ordered.sort(regenerate ? priorityFirst : dueFirst);
  if (regenerate && ordered.map((task) => task.id).join('|') === baselineOrder && ordered.length > 1) ordered.reverse();

  // Reserve previously applied ranges before finding gaps for the remaining tasks.
  const saved = new Map<string, number>();
  if (settings.preservePlannedTimes && !regenerate) {
    const today = dateKey(now);
    for (const task of ordered) {
      if (task.plannedFor === today && task.startAt != null && dateKey(task.startAt) === today) {
        saved.set(task.id, task.startAt);
      }
    }
    ordered.sort((a, b) => Number(saved.has(b.id)) - Number(saved.has(a.id)));
  }
  const occupied: DayPlanBlock[] = [...fixed];
  const planned: DayPlanBlock[] = [];
  const unscheduled: DayPlanBlock[] = [];
  for (const task of ordered) {
    const durationMin = Math.max(1, task.estimateMin ?? 30);
    const duration = durationMin * MINUTE;
    const dueAt = task.dueAt == null ? null : task.allDay ? endOfDay(task.dueAt).getTime() : task.dueAt;
    const gaps = saved.has(task.id) ? [] : freeGaps(startAt, endAt, occupied);
    const fits = gaps.flatMap((gap) => {
      const candidate = Math.ceil(Math.max(startAt, gap.start) / (STEP_MIN * MINUTE)) * STEP_MIN * MINUTE;
      return candidate + duration <= gap.end ? [candidate] : [];
    });
    const beforeDue = dueAt == null ? [] : fits.filter((candidate) => candidate + duration <= dueAt);
    const picked = saved.get(task.id) ?? beforeDue[0] ?? fits[0];
    const block: DayPlanBlock = {
      id: `task:${task.id}`,
      taskId: task.id,
      kind: 'task',
      title: task.title,
      startAt: picked ?? null,
      endAt: picked == null ? null : picked + duration,
      durationMin,
      categoryId: task.categoryId,
      priority: task.priority,
      dueAt,
      allDay: task.allDay,
      mightBeLate: picked != null && dueAt != null && picked + duration > dueAt,
    };
    if (picked == null) unscheduled.push(block);
    else {
      planned.push(block);
      occupied.push(block);
    }
  }

  return {
    blocks: [...planned, ...fixed].sort((a, b) => (a.startAt ?? 0) - (b.startAt ?? 0)),
    unscheduled,
    startAt,
    endAt,
  };
}

export function withDayPlanTime(block: DayPlanBlock, startAt: number | null): DayPlanBlock {
  if (startAt == null) return { ...block, startAt: null, endAt: null, mightBeLate: false };
  const endAt = startAt + block.durationMin * MINUTE;
  return { ...block, startAt, endAt, mightBeLate: block.dueAt != null && endAt > block.dueAt };
}

export function overlapsDayPlan(startAt: number, durationMin: number, other: DayPlanBlock): boolean {
  if (other.startAt == null || other.endAt == null) return false;
  const endAt = startAt + durationMin * MINUTE;
  return startAt < other.endAt && endAt > other.startAt;
}

function freeGaps(startAt: number, endAt: number, occupied: readonly DayPlanBlock[]) {
  const intervals = occupied
    .filter((block) => block.startAt != null && block.endAt != null && block.endAt > startAt && block.startAt < endAt)
    .map((block) => ({ start: Math.max(startAt, block.startAt as number), end: Math.min(endAt, block.endAt as number) }))
    .sort((a, b) => a.start - b.start);
  const gaps: { start: number; end: number }[] = [];
  let cursor = startAt;
  for (const interval of intervals) {
    if (interval.start > cursor) gaps.push({ start: cursor, end: interval.start });
    cursor = Math.max(cursor, interval.end);
  }
  if (cursor < endAt) gaps.push({ start: cursor, end: endAt });
  return gaps;
}

function dueTime(task: Task) {
  if (task.dueAt == null) return Number.POSITIVE_INFINITY;
  return task.allDay ? endOfDay(task.dueAt).getTime() : task.dueAt;
}
