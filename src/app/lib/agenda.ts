import { MINUTE, formatWeekday, isSameDay, startOfDay } from './dates';
import { DAY_MIN, atMinutes, taskSpan } from './time-grid';
import type { Task } from './types';

export interface AgendaItem {
  task: Task;
  /** Start and end clipped to the day, as the block appears on that day's grid. */
  start: number;
  end: number;
  minutes: number;
}

/** Timed blocks that fall on `day`, in time order. All-day tasks are not blocks. */
export function dayAgenda(tasks: readonly Task[], day: number): AgendaItem[] {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = atMinutes(dayStart, DAY_MIN);
  return tasks
    .flatMap((task) => {
      if (task.allDay) return [];
      const span = taskSpan(task);
      if (!span || span.end <= dayStart || span.start >= dayEnd) return [];
      const start = Math.max(span.start, dayStart);
      const end = Math.min(span.end, dayEnd);
      return [{ task, start, end, minutes: Math.round((end - start) / MINUTE) }];
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

const hoursFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** "3 blocks · 4.5 hours scheduled" */
export function agendaSummary(items: readonly AgendaItem[]): string {
  const hours = items.reduce((sum, i) => sum + i.minutes, 0) / 60;
  return `${items.length} ${items.length === 1 ? 'block' : 'blocks'} · ${hoursFormat.format(hours)} ${hours === 1 ? 'hour' : 'hours'} scheduled`;
}

/** "Today’s agenda", or the weekday name for any other day ("Friday’s agenda"). */
export function agendaTitle(day: number, now = Date.now()): string {
  return `${isSameDay(day, now) ? 'Today' : formatWeekday(day, 'long')}’s agenda`;
}

export const durationLabel = (minutes: number) => `${minutes} min`;
