import { addDays, DAY, dateKey, endOfDay, fromDateKey, startOfDay, startOfWeek } from './dates';
import type { Priority, Status, Task } from './types';
import { PRIORITY_RANK } from './types';

export const live = (t: Task) => t.deletedAt == null;
export const isDone = (t: Task) => t.status === 'done';

/** The moment that matters for a task: due date for deadlines. */
export function deadline(t: Task): number | null {
  if (t.dueAt == null) return null;
  return t.allDay ? endOfDay(t.dueAt).getTime() : t.dueAt;
}

export function isOverdue(t: Task, now = Date.now()): boolean {
  const d = deadline(t);
  return d != null && !isDone(t) && t.type !== 'perpetual' && d < now;
}

export function isDueToday(t: Task, now = Date.now()): boolean {
  return t.dueAt != null && !isDone(t) && dateKey(t.dueAt) === dateKey(now);
}

export function progress(t: Task): { done: number; total: number; percent: number } {
  const total = t.subtasks.length;
  const done = t.subtasks.filter((s) => s.done).length;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}

export function blockers(t: Task, byId: Map<string, Task>): Task[] {
  return t.dependsOn.map((id) => byId.get(id)).filter((d): d is Task => !!d && live(d) && !isDone(d));
}

/** Would making `taskId` depend on `dependsOnId` create a cycle? */
export function wouldCreateCycle(taskId: string, dependsOnId: string, byId: Map<string, Task>): boolean {
  if (taskId === dependsOnId) return true;
  const stack = [dependsOnId];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop() as string;
    if (id === taskId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const t = byId.get(id);
    if (t) stack.push(...t.dependsOn);
  }
  return false;
}

/** Calendar placement time: start time, else due time. */
export function anchorTime(t: Task): number | null {
  return t.startAt ?? t.dueAt;
}

export function reminderTime(t: Task): number | null {
  if (t.reminderMinutes == null) return null;
  const a = anchorTime(t);
  if (a == null) return null;
  return a - t.reminderMinutes * 60_000;
}

export type SortKey = 'due' | 'priority' | 'created' | 'updated' | 'title' | 'manual';

export function sortTasks(tasks: Task[], key: SortKey): Task[] {
  const arr = [...tasks];
  const dueVal = (t: Task) => deadline(t) ?? Number.POSITIVE_INFINITY;
  arr.sort((a, b) => {
    switch (key) {
      case 'due':
        return dueVal(a) - dueVal(b) || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      case 'priority':
        return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || dueVal(a) - dueVal(b);
      case 'created':
        return b.createdAt - a.createdAt;
      case 'updated':
        return b.updatedAt - a.updatedAt;
      case 'title':
        return a.title.localeCompare(b.title);
      case 'manual':
        return a.position - b.position;
      default:
        return 0;
    }
  });
  return arr;
}

export type DueFilter = 'any' | 'overdue' | 'today' | 'week' | 'none' | 'custom' | 'today-plan' | 'focus';

export function isFocusTask(task: Task, now: number): boolean {
  const due = deadline(task);
  return live(task) && !isDone(task) && task.type !== 'perpetual' &&
    (task.priority === 'urgent' || task.priority === 'high') &&
    due != null && due < addDays(startOfDay(now), 4).getTime();
}

export interface TaskFilter {
  q: string;
  status: Status | 'any' | 'open';
  priority: Priority | 'any';
  category: string | 'any';
  assignee: string | 'any';
  due: DueFilter;
  /** Custom due range (local date keys, inclusive); '' leaves that end open. Only used when due is "custom". */
  from: string;
  to: string;
}

export const EMPTY_FILTER: TaskFilter = { q: '', status: 'open', priority: 'any', category: 'any', assignee: 'any', due: 'any', from: '', to: '' };

/** `weekStart` decides which days "This week" covers (0 = Sunday, 1 = Monday). */
export function matchesFilter(t: Task, f: TaskFilter, now = Date.now(), weekStart: 0 | 1 = 1): boolean {
  if (!live(t)) return false;
  if (f.status === 'open' && isDone(t)) return false;
  if (f.status !== 'any' && f.status !== 'open' && t.status !== f.status) return false;
  if (f.priority !== 'any' && t.priority !== f.priority) return false;
  if (f.category !== 'any') {
    if (f.category === 'none' ? t.categoryId !== null : t.categoryId !== f.category) return false;
  }
  if (f.assignee !== 'any' && t.assigneeId !== f.assignee) return false;
  if (f.due !== 'any') {
    if (f.due === 'today-plan') {
      const today = dateKey(now);
      if (isDone(t) ? t.completedAt == null || dateKey(t.completedAt) !== today : workDay(t, today) !== today) return false;
    }
    if (f.due === 'focus' && !isFocusTask(t, now)) return false;
    if (f.due === 'none' && t.dueAt != null) return false;
    if (f.due === 'overdue' && !isOverdue(t, now)) return false;
    if (f.due === 'today' && (t.dueAt == null || dateKey(t.dueAt) !== dateKey(now))) return false;
    if (f.due === 'week') {
      const start = startOfWeek(now, weekStart).getTime();
      if (t.dueAt == null || t.dueAt < start || t.dueAt >= addDays(start, 7).getTime()) return false;
    }
    if (f.due === 'custom') {
      if (t.dueAt == null) return false;
      if (f.from && t.dueAt < fromDateKey(f.from).getTime()) return false;
      if (f.to && t.dueAt >= addDays(fromDateKey(f.to), 1).getTime()) return false;
    }
  }
  if (f.q) {
    const q = f.q.toLowerCase();
    const hay = `${t.title} ${t.description} TM-${t.seq} ${t.subtasks.map((s) => s.title).join(' ')}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export interface PlanItem {
  task: Task;
  score: number;
  reason: string;
  minutes: number;
}

const PRIORITY_SCORE: Record<Priority, number> = { urgent: 40, high: 25, medium: 10, low: 0 };

/**
 * Smart daily plan: score open, unblocked tasks by urgency and importance,
 * then fill the day up to the user's capacity.
 */
export function suggestPlan(tasks: Task[], byId: Map<string, Task>, capacityMin: number, now = Date.now()): PlanItem[] {
  const today = startOfDay(now).getTime();
  const scored: PlanItem[] = [];
  for (const t of tasks) {
    if (!live(t) || isDone(t)) continue;
    if (blockers(t, byId).length) continue;
    const d = deadline(t);
    let score = PRIORITY_SCORE[t.priority];
    let reason = '';
    if (d != null && d < now) {
      const days = Math.max(1, Math.round((now - d) / DAY));
      score += 100 + Math.min(days, 14) * 4;
      reason = `Overdue by ${days} day${days === 1 ? '' : 's'}`;
    } else if (d != null && d < today + DAY) {
      score += 70;
      reason = 'Due today';
    } else if (d != null && d < today + 3 * DAY) {
      score += 35;
      reason = 'Due in the next 3 days';
    } else if (d != null && d < today + 7 * DAY) {
      score += 15;
      reason = 'Due this week';
    }
    if (t.plannedFor === dateKey(now)) {
      score += 50;
      reason ||= 'Planned for today';
    }
    if (t.status === 'in_progress') {
      score += 20;
      reason ||= 'Already in progress';
    }
    if (t.startAt != null && dateKey(t.startAt) === dateKey(now)) {
      score += 30;
      reason ||= 'Starts today';
    }
    if (!reason) {
      if (t.priority === 'urgent' || t.priority === 'high') reason = `${t.priority === 'urgent' ? 'Urgent' : 'High'} priority`;
      else continue;
    }
    scored.push({ task: t, score, reason, minutes: t.estimateMin ?? 30 });
  }
  scored.sort((a, b) => b.score - a.score);
  const plan: PlanItem[] = [];
  let used = 0;
  for (const item of scored) {
    if (used + item.minutes > capacityMin && plan.length > 0) continue;
    plan.push(item);
    used += item.minutes;
  }
  return plan;
}

/** Completed-per-day counts and summary metrics for Insights. */
export function computeInsights(tasks: Task[], days: number, now = Date.now(), weekStart: 0 | 1 = 1) {
  const from = startOfDay(now - (days - 1) * DAY).getTime();
  const all = tasks.filter(live);
  const completed = all.filter((t) => t.completedAt != null && t.completedAt >= from && t.status === 'done');
  const created = all.filter((t) => t.createdAt >= from);
  const perDay: { key: string; date: number; completed: number; created: number }[] = [];
  for (let i = 0; i < days; i++) {
    const date = startOfDay(from + i * DAY + 2 * 3600_000).getTime();
    perDay.push({ key: dateKey(date), date, completed: 0, created: 0 });
  }
  const idx = new Map(perDay.map((d, i) => [d.key, i]));
  for (const t of completed) {
    const i = idx.get(dateKey(t.completedAt as number));
    if (i !== undefined && perDay[i]) perDay[i].completed++;
  }
  for (const t of created) {
    const i = idx.get(dateKey(t.createdAt));
    if (i !== undefined && perDay[i]) perDay[i].created++;
  }
  const withDeadline = completed.filter((t) => t.dueAt != null);
  const onTime = withDeadline.filter((t) => (t.completedAt as number) <= (deadline(t) as number));
  const cycle = completed.map((t) => (t.completedAt as number) - t.createdAt).filter((ms) => ms > 0);
  const avgCycleDays = cycle.length ? cycle.reduce((a, b) => a + b, 0) / cycle.length / DAY : 0;
  const dueInRange = all.filter((t) => {
    const d = deadline(t);
    return d != null && d >= from && d <= now && t.type !== 'perpetual';
  });
  const dueDone = dueInRange.filter((t) => isDone(t));
  const byWeekday = Array.from({ length: 7 }, () => 0);
  for (const t of completed) byWeekday[new Date(t.completedAt as number).getDay()]++;
  const weekStartTs = startOfWeek(now, weekStart).getTime();
  return {
    perDay,
    completedCount: completed.length,
    createdCount: created.length,
    completionRate: dueInRange.length ? dueDone.length / dueInRange.length : null,
    onTimeRate: withDeadline.length ? onTime.length / withDeadline.length : null,
    avgCycleDays,
    overdueNow: all.filter((t) => isOverdue(t, now)).length,
    completedThisWeek: all.filter((t) => t.completedAt != null && t.completedAt >= weekStartTs && isDone(t)).length,
    byWeekday,
    completed,
  };
}

/** Minutes a task is expected to take; tasks without an estimate count as 30, as in Plan My Day. */
export const taskMinutes = (t: Task) => t.estimateMin ?? 30;

/**
 * The local day an open one-time task's work falls on: the day it's planned for, else its due day.
 * Anything planned or due before today carries over to today. null = unscheduled, done or perpetual.
 */
export function workDay(t: Task, todayKey: string): string | null {
  if (!live(t) || isDone(t) || t.type === 'perpetual') return null;
  const key = t.plannedFor ?? (t.dueAt != null ? dateKey(t.dueAt) : null);
  if (key == null) return null;
  return key < todayKey ? todayKey : key;
}

/** Today's overview for Home: progress, capacity and the next 7 days of workload. */
export function todayOverview(tasks: Task[], now: number, capacityMin: number) {
  const todayKey = dateKey(now);
  const all = tasks.filter(live);
  const open = all.filter((t) => !isDone(t));
  const overdue = open.filter((t) => isOverdue(t, now));
  const dueToday = open.filter((t) => t.type !== 'perpetual' && t.dueAt != null && dateKey(t.dueAt) === todayKey && !isOverdue(t, now));
  const doneToday = all.filter((t) => isDone(t) && t.completedAt != null && dateKey(t.completedAt) === todayKey);
  const loggedToday = all.reduce((n, t) => n + (t.type === 'perpetual' ? t.completions.filter((c) => dateKey(c) === todayKey).length : 0), 0);
  const remaining = open.filter((t) => workDay(t, todayKey) === todayKey);
  const scheduledMin = remaining.reduce((a, t) => a + taskMinutes(t), 0);
  const doneMin = doneToday.reduce((a, t) => a + taskMinutes(t), 0);
  const total = doneToday.length + remaining.length;

  const week = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(startOfDay(now), i).getTime();
    return { key: dateKey(date), date, minutes: 0, count: 0 };
  });
  const byKey = new Map(week.map((d) => [d.key, d]));
  for (const t of open) {
    const d = byKey.get(workDay(t, todayKey) ?? '');
    if (!d) continue;
    d.minutes += taskMinutes(t);
    d.count++;
  }
  const today = week[0];
  if (today) today.minutes += doneMin;

  return {
    overdue,
    dueToday,
    doneToday,
    loggedToday,
    remaining,
    pending: open.filter((t) => t.type !== 'perpetual').length,
    inProgress: open.filter((t) => t.status === 'in_progress').length,
    progress: { done: doneToday.length, total, ratio: total ? doneToday.length / total : null },
    capacity: {
      capacityMin,
      scheduledMin,
      doneMin,
      availableMin: Math.max(0, capacityMin - scheduledMin - doneMin),
      overMin: Math.max(0, scheduledMin + doneMin - capacityMin),
      unestimated: remaining.filter((t) => t.estimateMin == null).length,
    },
    week,
  };
}

/**
 * Home's 7-day momentum and completion streak, from the local (D1-synced) copy, so Home needs no request.
 * Counts one-time tasks that are done now (a reopened task doesn't count) and perpetual-task logs for the streak.
 */
export function localMomentum(tasks: Task[], now = Date.now()) {
  const all = tasks.filter(live);
  const todayStart = startOfDay(now).getTime();
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(todayStart, i - 6).getTime();
    return { key: dateKey(date), date, completed: 0 };
  });
  const index = new Map(days.map((d, i) => [d.key, i]));
  const weekStart = days[0]?.date ?? todayStart;
  const prevStart = addDays(weekStart, -7).getTime();
  let previous = 0;
  let withDue = 0;
  let onTime = 0;
  const active = new Set<string>();
  for (const t of all) {
    if (t.type === 'perpetual') {
      for (const c of t.completions) active.add(dateKey(c));
      continue;
    }
    if (!isDone(t) || t.completedAt == null) continue;
    const at = t.completedAt;
    active.add(dateKey(at));
    const i = index.get(dateKey(at));
    if (i !== undefined && days[i]) {
      days[i].completed++;
      const d = deadline(t);
      if (d != null) {
        withDue++;
        if (at <= d) onTime++;
      }
    } else if (at >= prevStart && at < weekStart) previous++;
  }
  let streak = 0;
  let day = active.has(dateKey(now)) ? todayStart : addDays(todayStart, -1).getTime();
  // Same window as the server's STREAK_WINDOW_DAYS, so Home and Insights agree.
  while (active.has(dateKey(day)) && streak < 365) {
    streak++;
    day = addDays(day, -1).getTime();
  }
  return { days, current: days.reduce((a, d) => a + d.completed, 0), previous, onTimeRate: withDue ? onTime / withDue : null, streak };
}
