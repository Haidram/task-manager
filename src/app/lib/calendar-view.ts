import { categoryColorVar } from '../ui/primitives';
import { signal } from '@preact/signals';
import { type CalendarEvent, eventSource } from '../../lib/calendar';
import { addDays, fromDateKey, startOfDay } from './dates';
import { categoriesById, newTaskDefaults, state } from './store';
import type { Task } from './types';
import { openTask } from './ui-state';

export type DisplayEvent = CalendarEvent & { label?: string; color?: string };
const external = new WeakMap<Task, DisplayEvent>();
export const selectedEvent = signal<DisplayEvent | null>(null);
export const eventOf = (task: Task) => external.get(task);
export const providerColor = (provider: string) => (provider === 'google' ? '#15803d' : '#2563eb');
export const categoryOf = (task: Task) => categoriesById.value.get(task.categoryId ?? '');
export function calendarColor(task: Task) {
  const event = eventOf(task);
  return event ? event.color || providerColor(event.provider) : categoryColorVar(categoryOf(task));
}
export function calendarLabel(task: Task) {
  const event = eventOf(task);
  return event ? `${event.provider === 'google' ? 'G' : 'O'} · ${event.label || event.calendarId}` : (categoryOf(task)?.name ?? 'Uncategorised');
}
export const providerName = (provider: string) => (provider === 'google' ? 'Google Calendar' : 'Outlook Calendar');
export function openCalendarItem(task: Task) {
  const event = eventOf(task);
  if (event) selectedEvent.value = event;
  else openTask(task.id);
}
export function eventTimeline(e: CalendarEvent) {
  return {
    startAt: e.allDay ? fromDateKey(e.start).getTime() : Date.parse(e.start),
    dueAt: e.allDay ? addDays(fromDateKey(e.end), -1).getTime() : Date.parse(e.end),
    allDay: e.allDay,
  };
}
/** View-only adapters never enter the task store or productivity calculations. Split all-day spans for existing grids. */
export function calendarTasks(events: CalendarEvent[], start: number, end: number): Task[] {
  const sources = new Set(state.value.tasks.map((t) => t.source));
  return events.flatMap((e) => {
    const timeline = eventTimeline(e);
    const linked = sources.has(eventSource(e));
    const task: Task = {
      ...newTaskDefaults(),
      ...timeline,
      id: `external:${eventSource(e)}`,
      seq: 0,
      title: `${e.title}${linked ? ' · Linked task' : ''}`,
      description: e.description,
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    };
    if (!e.allDay) {
      external.set(task, e);
      return [task];
    }
    const days: Task[] = [];
    for (let d = Math.max(startOfDay(start).getTime(), timeline.startAt); d <= timeline.dueAt && d < end; d = addDays(d, 1).getTime()) {
      const instance = { ...task, id: `${task.id}:${d}`, startAt: null, dueAt: d };
      external.set(instance, e);
      days.push(instance);
    }
    return days;
  });
}
