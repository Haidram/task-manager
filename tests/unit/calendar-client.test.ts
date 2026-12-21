import { afterEach, expect, test, vi } from 'vitest';
import { cachedEvents, syncCalendar } from '../../src/app/lib/calendar-client';
import { calendarUser, invalidateCalendar, verifyCalendarUser } from '../../src/app/lib/calendar-privacy';
import { cacheKeys, calendarKey, writeCalendarCache } from '../../src/app/lib/calendar-cache';
import type { MailAccount } from '../../src/app/lib/inbox';

function storage() {
  const data = new Map<string, string>();
  return { get length() { return data.size; }, key: (i: number) => [...data.keys()][i] ?? null, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); }, clear: () => data.clear() } satisfies Storage;
}
const account = (id: string): MailAccount => ({ id, provider: 'google', email: `${id}@example.com`, emailEnabled: true, calendarEnabled: true, calendarAuthorized: true, filterMode: 'starred', filterValue: '', lastSyncAt: null, lastError: null, createdAt: 1 });
const range = { start: '2027-01-01T00:00:00Z', end: '2027-01-02T00:00:00Z' };
function setup() { const s = storage(); vi.stubGlobal('localStorage', s); calendarUser.value = 'u'; return s; }
afterEach(() => { calendarUser.value = null; vi.unstubAllGlobals(); });

test('valid cache hit makes zero backend requests', async () => {
  const s = setup(), a = account('hit');
  writeCalendarCache(s, calendarKey('u', a.id, 'google', '*', range), { at: Date.now(), calendarIds: [], events: [] });
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  expect((await syncCalendar('u', a, range)).events).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
  calendarUser.value = null; expect(cachedEvents('u', a, range)).toBeNull();
});
test('concurrent identical requests share one promise and one backend call', async () => {
  setup(); const a = account('dedup');
  let finish: (r: Response) => void = () => {};
  const fetcher = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })); vi.stubGlobal('fetch', fetcher);
  const first = syncCalendar('u', a, range), second = syncCalendar('u', a, range);
  expect(first).toBe(second); expect(fetcher).toHaveBeenCalledTimes(1);
  finish(Response.json({ userId: 'u', calendars: [], partial: false })); await first;
  await syncCalendar('u', a, range, true); expect(fetcher).toHaveBeenCalledTimes(1);
});
test('inflight responses after logout cannot repopulate storage', async () => {
  const s = setup(); let finish: (r: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
  const work = syncCalendar('u', account('logout'), range);
  invalidateCalendar('u'); finish(Response.json({ userId: 'u', calendars: [], partial: false }));
  await expect(work).rejects.toThrow('Account changed'); expect(cacheKeys(s)).toHaveLength(0);
});
test('verified account switching clears old calendar data only', () => {
  const s = setup(); verifyCalendarUser('u');
  s.setItem('other-app', 'keep');
  writeCalendarCache(s, calendarKey('u', 'a', 'google', '*', range), { at: Date.now(), events: [], calendarIds: [] });
  verifyCalendarUser('v'); expect(cacheKeys(s)).toHaveLength(0); expect(s.getItem('other-app')).toBe('keep'); expect(calendarUser.value).toBe('v');
});
test('provider backoff blocks repeated attempts including other ranges', async () => {
  setup(); const a = account('rate');
  const fetcher = vi.fn(async () => Response.json({ error: 'Busy' }, { status: 429, headers: { 'retry-after': '300' } })); vi.stubGlobal('fetch', fetcher);
  await expect(syncCalendar('u', a, range)).rejects.toThrow('Busy');
  await expect(syncCalendar('u', a, { ...range, end: '2027-01-03T00:00:00Z' }, true)).rejects.toThrow(/wait until .*Busy/);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
