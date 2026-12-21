import type { CalendarEvent, CalendarProvider, CalendarRange } from '../../lib/calendar';

export const CALENDAR_PREFIX = 'tm:calendar:v1:';
export const CALENDAR_TTL = 15 * 60 * 1000;
export const CALENDAR_RETENTION = 7 * 86400000;
export const CALENDAR_LIMIT = 2 * 1024 * 1024;
export interface CacheEntry { at: number; events: CalendarEvent[]; names?: string[]; calendarIds?: string[]; partial?: boolean; retryAt?: number; reason?: string }
export function calendarKey(userId: string, accountId: string, provider: CalendarProvider, calendarId: string, range: CalendarRange) {
  return CALENDAR_PREFIX + JSON.stringify([userId, accountId, provider, calendarId, range.start, range.end]);
}
export function cacheKeys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => !!k?.startsWith(CALENDAR_PREFIX));
}
export function clearCalendarCache(storage: Storage, userId?: string, accountId?: string) {
  try {
    for (const key of cacheKeys(storage)) {
      try {
        const parts = JSON.parse(key.slice(CALENDAR_PREFIX.length));
        if ((!userId || parts[0] === userId) && (!accountId || parts[1] === accountId)) storage.removeItem(key);
      } catch { storage.removeItem(key); }
    }
  } catch { /* Storage may be disabled. */ }
}
export function readCalendarCache(storage: Storage, key: string, now = Date.now()): CacheEntry | null {
  try {
    const v = JSON.parse(storage.getItem(key) ?? 'null') as CacheEntry | null;
    if (!v || !Number.isFinite(v.at) || now < v.at || now - v.at >= CALENDAR_RETENTION || !Array.isArray(v.events)) {
      storage.removeItem(key); return null;
    }
    const parts = JSON.parse(key.slice(CALENDAR_PREFIX.length));
    if (!v.events.every((e) => e && e.accountId === parts[1] && e.provider === parts[2] && e.calendarId === parts[3] && typeof e.id === 'string' && typeof e.title === 'string' && typeof e.description === 'string' && typeof e.start === 'string' && typeof e.end === 'string' && Number.isFinite(Date.parse(e.start)) && Number.isFinite(Date.parse(e.end)))) { storage.removeItem(key); return null; }
    return v;
  } catch { try { storage.removeItem(key); } catch { /* unavailable */ } return null; }
}
/** UTF-16 accounting includes keys, safely overestimating UTF-8 for common metadata. Oldest ranges go first. */
export function writeCalendarCache(storage: Storage, key: string, entry: CacheEntry, now = Date.now()): boolean {
  try {
    const value = JSON.stringify(entry);
    const size = (key.length + value.length) * 2;
    if (size > CALENDAR_LIMIT) return false;
    const rows = cacheKeys(storage).filter((k) => k !== key).map((k) => ({ key: k, value: readCalendarCache(storage, k, now) })).filter((r) => r.value).sort((a, b) => (a.value?.at ?? 0) - (b.value?.at ?? 0));
    let total = rows.reduce((n, r) => n + (r.key.length + (storage.getItem(r.key)?.length ?? 0)) * 2, size);
    while (total > CALENDAR_LIMIT && rows.length) {
      const r = rows.shift();
      if (!r) break;
      total -= (r.key.length + (storage.getItem(r.key)?.length ?? 0)) * 2;
      storage.removeItem(r.key);
    }
    for (;;) {
      try { storage.setItem(key, value); return true; }
      catch { const r = rows.shift(); if (!r) return false; storage.removeItem(r.key); }
    }
  } catch { return false; }
}
