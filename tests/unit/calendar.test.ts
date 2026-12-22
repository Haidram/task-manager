import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { type CalendarEvent, eventSource } from '../../src/lib/calendar';
import { CALENDAR_LIMIT, CALENDAR_RETENTION, CALENDAR_TTL, cacheKeys, calendarKey, clearCalendarCache, readCalendarCache, writeCalendarCache } from '../../src/app/lib/calendar-cache';
import { fetchCalendars, googleEvent, graphEvent, validRange } from '../../src/server/calendar';
import { encrypt } from '../../src/server/crypto';
import { db } from '../../src/server/db';
import type { AccountRow } from '../../src/server/mail';
import { scopes } from '../../src/server/oauth';
import { saveChangesDetailed, validateChanges } from '../../src/server/userdata';
import { createD1 } from './stubs/d1';
import { GET as calendarEndpoint } from '../../src/pages/api/calendar';
import { createSession } from '../../src/server/auth';

class MemoryStorage implements Storage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}
const event: CalendarEvent = { provider: 'google', accountId: 'a', calendarId: 'c', id: 'series_20270101', title: 'Review', description: 'Notes', start: '2027-01-01T09:00:00Z', end: '2027-01-01T10:00:00Z', allDay: false, timeZone: 'UTC' };
const range = { start: '2027-01-01T00:00:00Z', end: '2027-02-01T00:00:00Z' };
const key = calendarKey('u', 'a', 'google', 'c', range);
const account: AccountRow = { id: 'a', user_id: 'u', provider: 'google', email: 'u@example.com', access_token: '', refresh_token: null, expires_at: Date.now() + 3600000, filter_mode: 'starred', filter_value: '', last_sync_at: null, last_error: null, created_at: 0 };
const { d1, sqlite, rowsWritten } = createD1();
(env as unknown as { DB: D1Database }).DB = d1;
beforeAll(async () => {
  await db();
  sqlite.exec("INSERT INTO users (id, email, name, created_at) VALUES ('u', 'u@example.com', 'U', 0)");
  account.access_token = await encrypt('backend-only-token');
});
afterEach(() => vi.unstubAllGlobals());

describe('calendar cache', () => {
  test('keys isolate users, providers, accounts, calendars and ranges', () => {
    const keys = [key, calendarKey('v', 'a', 'google', 'c', range), calendarKey('u', 'b', 'google', 'c', range), calendarKey('u', 'a', 'microsoft', 'c', range), calendarKey('u', 'a', 'google', 'd', range), calendarKey('u', 'a', 'google', 'c', { ...range, end: '2027-01-03T00:00:00Z' })];
    expect(new Set(keys).size).toBe(6);
  });
  test('fresh for 15 minutes, stale until seven days, then removed', () => {
    const s = new MemoryStorage(), at = 1000;
    writeCalendarCache(s, key, { at, events: [event] }, at);
    expect(readCalendarCache(s, key, at + CALENDAR_TTL - 1)?.events).toEqual([event]);
    expect(readCalendarCache(s, key, at + CALENDAR_TTL)?.at).toBe(at);
    expect(readCalendarCache(s, key, at + CALENDAR_RETENTION)).toBeNull();
    expect(s.length).toBe(0);
  });
  test('scoped clearing preserves other application storage and accounts', () => {
    const s = new MemoryStorage();
    s.setItem('unrelated', 'keep'); s.setItem(key, 'a');
    const other = calendarKey('v', 'b', 'google', 'c', range); s.setItem(other, 'b');
    clearCalendarCache(s, 'u', 'a');
    expect(s.getItem(key)).toBeNull(); expect(s.getItem(other)).toBe('b'); expect(s.getItem('unrelated')).toBe('keep');
    clearCalendarCache(s); expect(s.length).toBe(1);
  });
  test('oldest ranges evicted within 2 MB and quota errors do not escape', () => {
    const s = new MemoryStorage();
    for (let i = 0; i < 12; i++) writeCalendarCache(s, calendarKey('u', 'a', 'google', 'c', { start: String(i), end: String(i + 1) }), { at: i + 1, events: [{ ...event, description: 'x'.repeat(100000) }] }, 20);
    const size = cacheKeys(s).reduce((n, k) => n + (k.length + (s.getItem(k)?.length ?? 0)) * 2, 0);
    expect(size).toBeLessThanOrEqual(CALENDAR_LIMIT); expect(s.length).toBeLessThan(12);
    expect(s.getItem(calendarKey('u', 'a', 'google', 'c', { start: '0', end: '1' }))).toBeNull();
    s.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
    expect(writeCalendarCache(s, key, { at: 20, events: [event] }, 20)).toBe(false);
  });
  test('corrupt and wrong-account events are not displayed', () => {
    const s = new MemoryStorage(); s.setItem(key, '{broken'); expect(readCalendarCache(s, key)).toBeNull();
    s.setItem(key, JSON.stringify({ at: Date.now(), events: [{ ...event, accountId: 'other' }] })); expect(readCalendarCache(s, key)).toBeNull();
  });
});

describe('provider adapters', () => {
  test('calendar scopes are read-only and preserve email access', () => {
    for (const provider of ['google', 'microsoft'] as const) {
      expect(scopes(provider, 'calendar')).toEqual(expect.arrayContaining(scopes(provider, 'connect')));
      expect(scopes(provider, 'calendar').join(' ')).not.toMatch(/readwrite|\.write/);
    }
  });
  test('bounded ranges reject invalid and excessively wide windows', () => {
    expect(validRange(range)).toBe(true); expect(validRange({ start: range.end, end: range.start })).toBe(false);
    expect(validRange({ start: range.start, end: '2028-01-01' })).toBe(false);
  });
  test('recurring occurrences remain distinct and all-day dates remain floating', () => {
    const e = googleEvent({ id: 'series_1', start: { date: '2027-01-01' }, end: { date: '2027-01-03' } }, account, 'c');
    expect(e).toMatchObject({ allDay: true, start: '2027-01-01', end: '2027-01-03' });
    expect(eventSource({ ...event, id: 'series_1' })).not.toBe(eventSource({ ...event, id: 'series_2' }));
    expect(googleEvent({ id: 'cancelled', status: 'cancelled' }, account, 'c')).toBeNull();
    expect(graphEvent({ id: 'occurrence', start: { dateTime: '2027-01-01T09:00:00', timeZone: 'UTC' }, end: { dateTime: '2027-01-01T10:00:00', timeZone: 'UTC' } }, account, 'c')?.start).toBe('2027-01-01T09:00:00Z');
  });
  test('pagination expands instances, bounds provider calls, and writes zero D1 rows', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      return Response.json(url.includes('calendarList') ? { items: [{ id: 'c', summary: 'Main' }] } : { items: [{ id: `occurrence-${calls.length}`, summary: '<b>Review</b>', start: { dateTime: event.start }, end: { dateTime: event.end } }], nextPageToken: 'next' });
    }));
    const before = rowsWritten();
    const result = await fetchCalendars(account, 'https://example.com', range);
    expect(result.partial).toBe(true); expect(calls.length).toBe(12); expect(calls[1]).toContain('singleEvents=true');
    expect(result.calendars[0]?.events[0]?.title).toBe('Review'); expect(rowsWritten()).toBe(before);
  });
  test('calendar discovery only requests provider metadata and writes no rows', async () => {
    const fetcher = vi.fn(async () => Response.json({ items: [{ id: 'c', summary: 'Main' }] }));
    vi.stubGlobal('fetch', fetcher);
    const before = rowsWritten();
    await expect(fetchCalendars(account, 'https://example.com')).resolves.toEqual({
      calendars: [{ id: 'c', name: 'Main', events: [] }],
      partial: false,
    });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('calendarList'), expect.anything());
    expect(rowsWritten()).toBe(before);
  });

  test('revocation and throttling return actionable errors with backoff', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    await expect(fetchCalendars(account, 'https://example.com', range)).rejects.toMatchObject({ status: 403 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429, headers: { 'retry-after': '300' } })));
    await expect(fetchCalendars(account, 'https://example.com', range)).rejects.toMatchObject({ status: 429, retryAfter: 300 });
  });
  test('Workers-compatible fetch rejects redirects without forwarding credentials', async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.redirect).toBe('manual');
      return Response.redirect('https://example.org/', 302);
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(fetchCalendars(account, 'https://example.com', range)).rejects.toThrow('Unexpected calendar provider redirect');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  test('Graph pagination cannot send credentials to another host', async () => {
    const fetcher = vi.fn(async () => Response.json({ value: [], '@odata.nextLink': 'https://attacker.example/steal' })); vi.stubGlobal('fetch', fetcher);
    await expect(fetchCalendars({ ...account, provider: 'microsoft' }, 'https://example.com', range)).rejects.toThrow('pagination'); expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

test('one task per event occurrence, including trash; tasks remain after account disconnection', async () => {
  async function save(id: string, source: string, deletedAt: number | null = null) {
    const changes = validateChanges({ upserts: [{ id, title: id, source, deletedAt }] });
    if (typeof changes === 'string') throw new Error(changes);
    return saveChangesDetailed('u', changes);
  }
  await save('t1', eventSource(event), 1);
  expect((await save('t2', eventSource(event))).gone).toEqual(['t2']);
  await save('t3', eventSource({ ...event, id: 'series_20270102' }));
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 2 });
  sqlite.exec("DELETE FROM mail_accounts WHERE user_id = 'u'");
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 2 });
});

test('calendar endpoint enforces session, ownership and independent calendar enablement', async () => {
  const jar = new Map<string, string>();
  const ctx = { cookies: { get: (k: string) => jar.has(k) ? { value: jar.get(k) } : undefined, set: (k: string, v: string) => jar.set(k, v), delete: (k: string) => jar.delete(k) }, url: new URL(`https://app.example/api/calendar?account=private&start=${range.start}&end=${range.end}`) } as never;
  expect((await calendarEndpoint(ctx)).status).toBe(401);
  await createSession(ctx, 'u');
  sqlite.exec("INSERT INTO users (id, email, name, created_at) VALUES ('v', 'v@example.com', 'V', 0)");
  sqlite.prepare('INSERT INTO mail_accounts (id, user_id, provider, email, access_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('private', 'v', 'google', 'v@example.com', 'never-exposed', Date.now() + 3600000, 0);
  expect((await calendarEndpoint(ctx)).status).toBe(404);
  sqlite.exec("UPDATE mail_accounts SET user_id = 'u' WHERE id = 'private'");
  expect((await calendarEndpoint(ctx)).status).toBe(403);
});
