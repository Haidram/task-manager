import { cacheKeys, CALENDAR_PREFIX, calendarKey, CALENDAR_TTL, readCalendarCache, writeCalendarCache } from './calendar-cache';
import { calendarEpoch, calendarUser, invalidateCalendar } from './calendar-privacy';
import type { CalendarBatch } from '../../lib/calendar';
import type { MailAccount } from './inbox';

const listRange = { start: 'list', end: 'list' };
const pending = new Map<string, Promise<CalendarList>>();

interface CalendarList {
  calendars: { id: string; name: string }[];
  at: number;
  partial: boolean;
}

export class CalendarListError extends Error {
  constructor(message: string, readonly authorizationRequired: boolean) {
    super(message);
  }
}

function readList(key: string): CalendarList | null {
  const entry = readCalendarCache(localStorage, key);
  if (!entry?.calendarIds?.every((id) => typeof id === 'string')) return null;
  return {
    calendars: entry.calendarIds.map((id, index) => ({ id, name: entry.names?.[index] || 'Unnamed calendar' })),
    at: entry.at,
    partial: !!entry.partial,
  };
}

export function calendarSnapshot(user: string, account: MailAccount) {
  if (calendarUser.value !== user) return { list: null, events: null };
  let events: CalendarList | null = null;
  let list: CalendarList | null = null;
  try {
    list = readList(calendarKey(user, account.id, account.provider, '*', listRange));
    const prefix = `${CALENDAR_PREFIX}${JSON.stringify([user, account.id, account.provider, '*']).slice(0, -1)},`;
    for (const key of cacheKeys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const parts = JSON.parse(key.slice(CALENDAR_PREFIX.length));
      if (parts[4] === 'list' || parts[4] === 'retry') continue;
      const entry = readList(key);
      if (entry && (!events || entry.at > events.at)) events = entry;
    }
  } catch { /* Browser caching is optional. */ }
  if (events && (!list || (!events.partial && events.at > list.at))) list = events;
  return { list, events };
}

export function loadCalendarList(user: string, account: MailAccount): Promise<CalendarList> {
  const key = calendarKey(user, account.id, account.provider, '*', listRange);
  const existing = pending.get(key);
  if (existing) return existing;
  const epoch = calendarEpoch.value;
  const current = () => calendarUser.value === user && calendarEpoch.value === epoch;
  const request = async () => {
    if (!current()) throw new Error('Calendar session changed. Open the calendar list again.');
    const cached = calendarSnapshot(user, account).list;
    if (cached && !cached.partial && Date.now() - cached.at < CALENDAR_TTL) return cached;
    const params = new URLSearchParams({ account: account.id, list: '1' });
    const res = await fetch(`/api/calendar?${params}`, { credentials: 'same-origin', signal: AbortSignal.timeout(30000) });
    if (!current()) throw new Error('Calendar session changed. Open the calendar list again.');
    if (res.status === 401) {
      invalidateCalendar(user);
      window.location.href = '/login';
      throw new Error('Session expired. Sign in again.');
    }
    const body = await res.json() as CalendarBatch & { userId?: string; error?: string; code?: string };
    if (!res.ok) {
      if (res.status === 403 || res.status === 404) invalidateCalendar(user, account.id);
      throw new CalendarListError(body.error ?? 'Calendars could not be loaded. Try again.', body.code === 'calendar_authorization_required');
    }
    if (body.userId !== user || !current()) throw new Error('Calendar session changed. Reload to continue.');
    const at = Date.now();
    const calendars = body.calendars.map(({ id, name }) => ({ id, name: name || 'Unnamed calendar' }));
    try {
      writeCalendarCache(localStorage, key, { at, events: [], names: calendars.map((c) => c.name), calendarIds: calendars.map((c) => c.id), partial: body.partial });
    } catch { /* Calendar choices are still available for this visit. */ }
    return { calendars, at, partial: body.partial };
  };
  const work = request().finally(() => pending.delete(key));
  pending.set(key, work);
  return work;
}
