import { addDays, dateKey, formatWeekday, startOfDay } from './dates';
import { deadline, isDone, isOverdue, live, workDay } from './tasks';
import type { Task } from './types';

/*
 * Insights figures computed from the synced task list (no request): deadline outcomes with the tasks behind them,
 * what is overdue now, the next seven days of scheduled work, and the summary banner. The server aggregates cover
 * history this browser can't see (reschedules, recurring occurrences); these cover the current state, so the counts
 * and the "inspect" lists always agree.
 */

/** Insights filters. 'any' = no filter; category 'none' = uncategorised. */
export interface InsightFilter {
  category: string;
  priority: string;
  assignee: string;
}
export const NO_FILTER: InsightFilter = { category: 'any', priority: 'any', assignee: 'any' };

export function matchesInsightFilter(t: Task, f: InsightFilter): boolean {
  if (f.category !== 'any' && (f.category === 'none' ? t.categoryId != null : t.categoryId !== f.category)) return false;
  if (f.priority !== 'any' && t.priority !== f.priority) return false;
  if (f.assignee !== 'any' && t.assigneeId !== f.assignee) return false;
  return true;
}

export interface DeadlineGroups {
  onTime: Task[];
  late: Task[];
  overdue: Task[];
  passed: number;
}

/**
 * One-time tasks whose deadline fell in [startMs, endMs) and has passed by `now`, split by outcome. Same rules as
 * the server: an all-day deadline lasts to the end of its day, and "on time" means completed by the deadline.
 */
export function deadlineGroups(tasks: readonly Task[], startMs: number, endMs: number, now: number, f: InsightFilter = NO_FILTER): DeadlineGroups {
  const g: DeadlineGroups = { onTime: [], late: [], overdue: [], passed: 0 };
  for (const t of tasks) {
    if (!live(t) || t.type !== 'one_time' || t.dueAt == null || t.dueAt < startMs || t.dueAt >= endMs || !matchesInsightFilter(t, f)) continue;
    const dl = deadline(t) as number;
    if (dl >= now) continue;
    g.passed++;
    if (!isDone(t)) g.overdue.push(t);
    else if (t.completedAt != null && t.completedAt <= dl) g.onTime.push(t);
    else g.late.push(t);
  }
  g.overdue.sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
  for (const list of [g.onTime, g.late]) list.sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  return g;
}

/** Open one-time tasks past their deadline right now (what the Tasks page's Overdue filter shows). */
export function overdueNow(tasks: readonly Task[], now: number, f: InsightFilter = NO_FILTER): Task[] {
  return tasks.filter((t) => live(t) && t.type === 'one_time' && isOverdue(t, now) && matchesInsightFilter(t, f));
}

export interface WorkloadDay {
  key: string;
  ms: number;
  count: number;
  /** Total estimated minutes, only when every task that day has a duration; otherwise null. */
  minutes: number | null;
  busy: boolean;
}

/** A task's duration when it's known: an estimate, or a timed start–end span. */
export function knownMinutes(t: Task): number | null {
  if (t.estimateMin != null && t.estimateMin > 0) return t.estimateMin;
  if (!t.allDay && t.startAt != null && t.dueAt != null && t.dueAt > t.startAt) return Math.round((t.dueAt - t.startAt) / 60_000);
  return null;
}

/**
 * Open tasks scheduled for each of the next seven days (tomorrow on), by the day they're planned for or due.
 * A day is busy when it clearly stands out (at least 3 tasks, the most of the week and at least twice the average of
 * the other days), or when its known durations exceed the daily capacity.
 */
export function upcomingWorkload(tasks: readonly Task[], now: number, capacityMin: number, f: InsightFilter = NO_FILTER): WorkloadDay[] {
  const today = startOfDay(now);
  const todayKey = dateKey(today);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(today, i + 1);
    return { key: dateKey(d), ms: d.getTime(), tasks: [] as Task[] };
  });
  const byKey = new Map(days.map((d) => [d.key, d]));
  for (const t of tasks) {
    if (!matchesInsightFilter(t, f)) continue;
    const k = workDay(t, todayKey);
    if (k) byKey.get(k)?.tasks.push(t);
  }
  const counts = days.map((d) => d.tasks.length);
  const max = Math.max(0, ...counts);
  const total = counts.reduce((a, b) => a + b, 0);
  return days.map((d) => {
    const count = d.tasks.length;
    const mins = d.tasks.map(knownMinutes);
    const minutes = count && mins.every((m) => m != null) ? mins.reduce<number>((a, m) => a + (m ?? 0), 0) : null;
    const othersAvg = (total - count) / 6;
    const standsOut = count >= 3 && count === max && count >= 2 * othersAvg;
    const overCapacity = minutes != null && capacityMin > 0 && minutes > capacityMin;
    return { key: d.key, ms: d.ms, count, minutes, busy: standsOut || overCapacity };
  });
}

export interface Summary {
  title: string;
  body: string;
  action: { label: string; href: string } | null;
  tone: 'warning' | 'positive' | 'neutral';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function workloadSentence(days: readonly WorkloadDay[]): string {
  const total = days.reduce((a, d) => a + d.count, 0);
  if (!total) return 'Nothing is scheduled for the next 7 days yet.';
  const top = [...days].sort((a, b) => b.count - a.count || a.ms - b.ms)[0] as WorkloadDay;
  const day = formatWeekday(top.ms, 'long');
  if (top.busy) return `${day} has ${plural(top.count, 'task')} scheduled, more than any other day. Review your workload.`;
  return `${plural(total, 'task')} ${total === 1 ? 'is' : 'are'} scheduled for the next 7 days, ${top.count} on ${day}.`;
}

/**
 * The one observation worth leading with, in order: overdue work, frequent postponing, the completion trend, then the
 * week ahead. Deterministic: the same figures always give the same sentence.
 */
export function summarize(x: {
  overdue: number;
  completed: number;
  previousCompleted: number;
  /** The previous period had any activity, so a comparison means something. */
  comparable: boolean;
  previousWords: string;
  reschedules: number;
  rescheduledTasks: number;
  postponed: number;
  workload: readonly WorkloadDay[];
  overdueHref: string;
  planHref: string;
}): Summary | null {
  const plan = { label: 'Plan next week', href: x.planHref };
  if (x.overdue > 0) {
    const body = x.reschedules
      ? `You made ${plural(x.reschedules, 'schedule change')} across ${plural(x.rescheduledTasks, 'task')}. Check which deadlines still work.`
      : 'Mark finished work done, or give each task a date you can keep.';
    return {
      title: `${plural(x.overdue, 'task')} ${x.overdue === 1 ? 'is' : 'are'} overdue`,
      body,
      action: { label: `Review ${plural(x.overdue, 'overdue task')}`, href: x.overdueHref },
      tone: 'warning',
    };
  }
  if (x.postponed >= 3) {
    return {
      title: `You postponed ${plural(x.postponed, 'deadline')}`,
      body: `${plural(x.rescheduledTasks, 'task')} had their due date moved. Frequent moves can mean a task needs splitting up or dropping.`,
      action: { label: 'Review postponed tasks', href: '#schedule-changes' },
      tone: 'warning',
    };
  }
  const diff = x.completed - x.previousCompleted;
  if (x.comparable && diff !== 0) {
    return {
      title: `You finished ${plural(Math.abs(diff), 'more task', 'more tasks').replace('more', diff > 0 ? 'more' : 'fewer')} than ${x.previousWords}`,
      body: workloadSentence(x.workload),
      action: plan,
      tone: diff > 0 ? 'positive' : 'neutral',
    };
  }
  if (x.completed > 0) {
    return { title: `You finished ${plural(x.completed, 'task')}`, body: workloadSentence(x.workload), action: plan, tone: 'positive' };
  }
  const upcoming = x.workload.reduce((a, d) => a + d.count, 0);
  if (upcoming > 0) return { title: `${plural(upcoming, 'task')} scheduled for the next 7 days`, body: workloadSentence(x.workload), action: plan, tone: 'neutral' };
  return null;
}
