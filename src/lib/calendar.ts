export type CalendarProvider = 'google' | 'microsoft';
export interface CalendarEvent {
  provider: CalendarProvider;
  accountId: string;
  calendarId: string;
  id: string;
  link?: string;
  location?: string;
  title: string;
  description: string;
  /** ISO instants for timed events; YYYY-MM-DD for floating all-day dates. End is exclusive. */
  start: string;
  end: string;
  allDay: boolean;
  timeZone: string;
}
export interface CalendarRange { start: string; end: string }
export interface CalendarBatch {
  calendars: { id: string; name: string; events: CalendarEvent[] }[];
  partial: boolean;
}
/** Occurrence ids from expanded provider views, never a series master id. */
export function eventSource(e: CalendarEvent): string {
  return `calendar:${JSON.stringify([e.provider, e.accountId, e.calendarId, e.id])}`;
}
export function validCalendarSource(source: unknown): boolean {
  if (typeof source !== 'string' || !source.startsWith('calendar:')) return false;
  try {
    const p: unknown = JSON.parse(source.slice(9));
    return Array.isArray(p) && p.length === 4 && (p[0] === 'google' || p[0] === 'microsoft') && p.slice(1).every((v) => typeof v === 'string' && v.length > 0 && v.length <= 2048);
  } catch { return false; }
}
