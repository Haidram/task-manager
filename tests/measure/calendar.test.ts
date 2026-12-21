import { env } from 'cloudflare:workers';
import { writeFileSync } from 'node:fs';
import { afterAll, expect, test, vi } from 'vitest';
import { createSession, upsertUser } from '../../src/server/auth';
import { encrypt } from '../../src/server/crypto';
import { db } from '../../src/server/db';
import { GET as calendar } from '../../src/pages/api/calendar';
import { GET as integrations } from '../../src/pages/api/integrations/index';
import { measuredD1 } from './d1';

const { d1, measure, mf } = await measuredD1();
(env as unknown as { DB: D1Database }).DB = d1;
const out: Record<string, unknown> = {};
const cost = (m: { read: number; written: number; queries: number; cpuMs: number }) => ({ read: m.read, written: m.written, queries: m.queries, nodeCpuMs: m.cpuMs });
test('calendar miss, cache hit, authorization listing and token refresh costs', async () => {
  await db();
  const user = await upsertUser('google', 'calendar-measure', 'calendar@example.com', 'Calendar');
  const jar = new Map<string, string>();
  const ctx = { cookies: { get: (k: string) => jar.has(k) ? { value: jar.get(k) } : undefined, set: (k: string, v: string) => jar.set(k, v), delete: (k: string) => jar.delete(k) }, url: new URL('https://example.com/api/calendar?account=a&start=2027-01-01T00:00:00Z&end=2027-02-01T00:00:00Z') } as never;
  await createSession(ctx, user.id);
  await d1.prepare('INSERT INTO mail_accounts (id, user_id, provider, email, access_token, refresh_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind('a', user.id, 'google', 'calendar@example.com', await encrypt('access'), await encrypt('refresh'), Date.now() + 3600000, Date.now()).run();
  await d1.prepare('INSERT INTO integration_settings (account_id, calendar_enabled, calendar_authorized) VALUES (?, 1, 1)').bind('a').run();
  let calls = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    calls++;
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'new-access', token_type: 'Bearer', expires_in: 3600 });
    if (url.includes('calendarList')) return Response.json({ items: [{ id: 'main', summary: 'Main' }] });
    return Response.json({ items: Array.from({ length: 100 }, (_, i) => ({ id: `e${i}`, summary: 'Event', start: { dateTime: '2027-01-02T09:00:00Z' }, end: { dateTime: '2027-01-02T10:00:00Z' } })) });
  }));
  out.accountListing = cost(await measure(async () => integrations(ctx)));
  calls = 0;
  const miss = await measure(async () => calendar(ctx));
  expect(miss.value.status).toBe(200); expect(miss.written).toBe(0);
  out.rangeMiss = { ...cost(miss), workerRequests: 1, providerCalls: calls, eventRowsWritten: 0 };
  out.validBrowserCacheHit = { read: 0, written: 0, queries: 0, workerRequests: 0, providerCalls: 0, eventRowsWritten: 0 };
  await d1.prepare('UPDATE mail_accounts SET expires_at = 0 WHERE id = ?').bind('a').run();
  calls = 0;
  const refresh = await measure(async () => calendar(ctx));
  expect(refresh.value.status).toBe(200);
  out.rangeMissWithTokenRefresh = { ...cost(refresh), providerCalls: calls, eventRowsWritten: 0 };
  out.assumptions = 'Warm isolate; one account, one calendar, 100 events, one page; session not due for renewal; local workerd D1 counters. Node CPU includes proxy overhead and is not Worker CPU.';
});
afterAll(async () => {
  vi.unstubAllGlobals();
  writeFileSync('tests/measure/results-calendar.json', JSON.stringify(out, null, 2));
  await mf.dispose();
});
