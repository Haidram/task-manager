import { type CalendarBatch, type CalendarEvent, type CalendarRange, eventSource } from '../../lib/calendar';
import type { MailAccount } from './inbox';
import { cacheKeys, calendarKey, CALENDAR_PREFIX, CALENDAR_TTL, readCalendarCache, writeCalendarCache } from './calendar-cache';
import { calendarEpoch, calendarUser, invalidateCalendar } from './calendar-privacy';
import { eventTimeline } from './calendar-view';
import { addDays } from './dates';

export interface CachedEvents { calendars: {id:string;name:string}[]; events: CalendarEvent[]; at: number; partial: boolean; persistent: boolean }
type CalendarAccount = Pick<MailAccount, 'id' | 'provider'>;
const pending = new Map<string, Promise<CachedEvents>>();
const cooldown = new Map<string, { until: number; reason: string }>();
export function cachedEvents(user: string, account: CalendarAccount, range: CalendarRange): CachedEvents | null {
  if (calendarUser.value !== user) return null;
  try {
    const manifest = readCalendarCache(localStorage, calendarKey(user, account.id, account.provider, '*', range));
    if (!manifest?.calendarIds?.every((id) => typeof id === 'string')) return null;
    const entries = manifest.calendarIds.map((id) => readCalendarCache(localStorage, calendarKey(user, account.id, account.provider, id, range)));
    if (entries.some((e) => !e || e.at !== manifest.at)) return null;
    return { calendars: manifest.calendarIds.map((id,i)=>({id,name:manifest.names?.[i] || id})), events: entries.flatMap((e) => e?.events ?? []), at: manifest.at, partial: !!manifest.partial, persistent: true };
  } catch { return null; }
}

/** Read upcoming occurrences from complete cache entries across the Calendar's day, week and month views. */
export function cachedUpcomingEvents(user: string, now: number) {
  if (calendarUser.value !== user) return [];
  try {
    const ranges = cacheKeys(localStorage).flatMap((key) => {
      const [owner, id, provider, calendar, start, end] = JSON.parse(key.slice(CALENDAR_PREFIX.length));
      if (owner !== user || typeof id !== 'string' || (provider !== 'google' && provider !== 'microsoft') || calendar !== '*') return [];
      const from = Date.parse(start);
      const to = Date.parse(end);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= now) return [];
      const account: CalendarAccount = { id, provider };
      const cached = cachedEvents(user, account, { start, end });
      return cached ? [{ account, from, to, cached }] : [];
    }).sort((a, b) => b.cached.at - a.cached.at);
    const seen = new Set<string>();
    return ranges.flatMap(({ account, cached }) => {
      const calendars = new Map(cached.calendars.map((calendar) => [calendar.id, calendar]));
      return cached.events.flatMap((event) => {
        const id = eventSource(event);
        const calendar = calendars.get(event.calendarId);
        const { startAt, dueAt } = eventTimeline(event);
        const end = event.allDay ? addDays(dueAt, 1).getTime() : dueAt;
        if (!calendar || seen.has(id) || end <= now) return [];
        if (ranges.some((newer) => !newer.cached.partial && newer.cached.at > cached.at && newer.account.id === account.id &&
          newer.account.provider === account.provider && newer.from < end && newer.to > startAt)) return [];
        seen.add(id);
        return [{ event, account, calendar, startAt, end }];
      });
    });
  } catch {
    return [];
  }
}
export function syncCalendar(user: string, account: MailAccount, range: CalendarRange, force = false): Promise<CachedEvents> {
  const key = calendarKey(user, account.id, account.provider, '*', range);
  const existing = pending.get(key);
  if (existing) return existing;
  const epoch = calendarEpoch.value;
  const started = Date.now();
  const execute = async () => {
    if (calendarUser.value !== user || calendarEpoch.value !== epoch) throw new Error('Calendar session changed. Reload to continue.');
    const cached = cachedEvents(user, account, range);
    if (cached && (Date.now() - cached.at < (force ? 60_000 : CALENDAR_TTL) || cached.at >= started)) return cached;
    const throttleKey = `${user}:${account.id}`;
    const backoffKey = calendarKey(user, account.id, account.provider, '*', { start: 'retry', end: 'retry' });
    try {
      const previous = readCalendarCache(localStorage, backoffKey);
      const until = Math.max(previous?.retryAt ?? 0, force && previous ? previous.at + 60000 : 0);
      if (until > Date.now()) throw new Error(`Please wait until ${new Date(until).toLocaleTimeString()} to refresh. ${previous?.reason ?? ''}`);
    } catch (err) { if (err instanceof Error && err.message.startsWith('Please wait')) throw err; }
    const blocked = cooldown.get(throttleKey);
    if (blocked && blocked.until > Date.now()) throw new Error(blocked.reason);
    const params = new URLSearchParams({ account: account.id, ...range });
    const res = await fetch(`/api/calendar?${params}`, { credentials: 'same-origin', signal: AbortSignal.timeout(90000) });
    if (res.status === 401) { invalidateCalendar(user); window.location.href = '/login'; throw new Error('Session expired. Sign in again.'); }
    const body = await res.json() as CalendarBatch & { userId: string; error?: string };
    if (!res.ok) {
      if (calendarEpoch.value !== epoch || calendarUser.value !== user) throw new Error('Session changed.');
      if (res.status === 403 || res.status === 404) {
        invalidateCalendar(user, account.id);
        cooldown.set(throttleKey, { until: Date.now() + 60000, reason: body.error ?? 'Check Calendar authorization in Settings.' });
        throw new Error(body.error ?? 'Check Calendar authorization in Settings.');
      }
      const seconds = Number(res.headers.get('retry-after'));
      const retryAt = Date.now() + Math.max(60000, Math.min(3600000, (seconds || 60) * 1000));
      cooldown.set(throttleKey, { until: retryAt, reason: body.error ?? 'Calendar sync failed.' });
      try { writeCalendarCache(localStorage, backoffKey, { at: Date.now(), events: [], retryAt, reason: body.error }); } catch { /* optional storage */ }
      throw new Error(body.error ?? 'Calendar sync failed. Try again later.');
    }
    if (body.userId !== user || calendarUser.value !== user || calendarEpoch.value !== epoch) { invalidateCalendar(user); throw new Error('Account changed. Reload to continue.'); }
    const at = Date.now();
    let persistent = true;
    const saveCache = () => {
      if (calendarUser.value !== user || calendarEpoch.value !== epoch) throw new Error('Calendar session changed.');
      try {
        writeCalendarCache(localStorage, backoffKey, { at, events: [] });
        for (const c of body.calendars) persistent = writeCalendarCache(localStorage, calendarKey(user, account.id, account.provider, c.id, range), { at, events: c.events }) && persistent;
        if (persistent) persistent = writeCalendarCache(localStorage, key, { at, events: [], names: body.calendars.map(c=>c.name), calendarIds: body.calendars.map((c) => c.id), partial: body.partial });
        if (persistent) persistent = cachedEvents(user, account, range) !== null;
      } catch { persistent = false; }
    };
    if (typeof navigator !== 'undefined' && navigator.locks) await navigator.locks.request('calendar-cache-write', saveCache);
    else saveCache();
    return { calendars: body.calendars.map(({id,name})=>({id,name})), events: body.calendars.flatMap((c) => c.events), at, partial: body.partial, persistent };
  };
  const work = (typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(`calendar:${user}:${account.id}`, execute) : execute()).finally(() => pending.delete(key));
  pending.set(key, work);
  return work;
}
