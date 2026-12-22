import type { CalendarBatch, CalendarEvent, CalendarRange } from '../lib/calendar';
import { accessToken, type AccountRow, Budget } from './mail';

export class CalendarError extends Error {
  constructor(message: string, public status = 502, public retryAfter = 60) { super(message); }
}
const MAX_CALLS = 12;
const MAX_CALENDARS = 8;
const MAX_EVENTS = 2000;
export function validRange(range: CalendarRange): boolean {
  const a = Date.parse(range.start), b = Date.parse(range.end);
  return Number.isFinite(a) && Number.isFinite(b) && b > a && b - a <= 43 * 86400000;
}
type GoogleDate = { date?: string; dateTime?: string; timeZone?: string };
interface GoogleEvent { htmlLink?:string; location?:string; id: string; summary?: string; description?: string; status?: string; start?: GoogleDate; end?: GoogleDate }
interface GraphEvent { webLink?:string; location?:{displayName?:string}; id: string; subject?: string; bodyPreview?: string; isCancelled?: boolean; isAllDay?: boolean; originalStartTimeZone?: string; start?: { dateTime: string; timeZone: string }; end?: { dateTime: string; timeZone: string } }
const plain = (s: string | undefined, max: number) => (s ?? '').replace(/<[^>]*>/g, '').slice(0, max);
export function googleEvent(e: GoogleEvent, a: AccountRow, calendarId: string): CalendarEvent | null {
  const start = e.start?.date ?? e.start?.dateTime, end = e.end?.date ?? e.end?.dateTime;
  if (e.status === 'cancelled' || !start || !end || !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end))) return null;
  return { provider: 'google', link:e.htmlLink, location:plain(e.location,300), accountId: a.id, calendarId, id: e.id, title: plain(e.summary, 300) || '(Untitled event)', description: plain(e.description, 2000), start, end, allDay: !!e.start?.date, timeZone: e.start?.timeZone ?? '' };
}
export function graphEvent(e: GraphEvent, a: AccountRow, calendarId: string): CalendarEvent | null {
  if (e.isCancelled || !e.start?.dateTime || !e.end?.dateTime) return null;
  // Graph is explicitly asked for UTC. Floating all-day dates retain their calendar dates.
  const instant = (s: string) => /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? s : `${s}Z`;
  const start = e.isAllDay ? e.start.dateTime.slice(0, 10) : instant(e.start.dateTime);
  const end = e.isAllDay ? e.end.dateTime.slice(0, 10) : instant(e.end.dateTime);
  if (!Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end))) return null;
  return { provider: 'microsoft', link:e.webLink, location:plain(e.location?.displayName,300), accountId: a.id, calendarId, id: e.id, title: plain(e.subject, 300) || '(Untitled event)', description: plain(e.bodyPreview, 2000), start, end, allDay: !!e.isAllDay, timeZone: e.start.timeZone };
}

export async function fetchCalendars(a: AccountRow, origin: string, range?: CalendarRange): Promise<CalendarBatch> {
  const budget = new Budget(MAX_CALLS);
  let token: string;
  try { token = await accessToken(a, origin, budget); }
  catch { throw new CalendarError('Calendar access expired. Authorize Calendar again in Settings.', 403); }
  async function get<T>(url: string, timeZone = 'UTC'): Promise<T> {
    const parsed = new URL(url);
    const expected = a.provider === 'google' ? 'www.googleapis.com' : 'graph.microsoft.com';
    if (parsed.protocol !== 'https:' || parsed.hostname !== expected || parsed.username || parsed.password || parsed.port) throw new CalendarError('Invalid provider pagination link.');
    if (!budget.take()) throw new CalendarError('Calendar request limit reached. Try a smaller date range.');
    if (!/^[\w /+:.()-]{1,128}$/.test(timeZone)) throw new CalendarError('Unsupported calendar time zone.');
    // Workers supports manual redirects without a compatibility flag. Never forward credentials.
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { authorization: `Bearer ${token}`, accept: 'application/json', Prefer: `outlook.timezone="${timeZone}", IdType="ImmutableId"` } });
    if (res.status >= 300 && res.status < 400) throw new CalendarError('Unexpected calendar provider redirect.');
    if (res.status === 401 || res.status === 403) throw new CalendarError('Calendar access was revoked or denied. Authorize Calendar again in Settings.', 403);
    if (res.status === 429 || res.status === 503) {
      const header = res.headers.get('retry-after') ?? '';
      const seconds = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000);
      throw new CalendarError('Calendar provider is busy. Wait before refreshing.', 429, Math.min(3600, Math.max(60, seconds || 60)));
    }
    if (!res.ok) throw new CalendarError(`Calendar provider request failed (${res.status}). Try again later.`);
    return await res.json() as T;
  }
  const calendars: CalendarBatch['calendars'] = [];
  let partial = false;
  let count = 0;
  let listUrl: string | null = a.provider === 'google'
    ? 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=100&fields=items(id,summary),nextPageToken'
    : 'https://graph.microsoft.com/v1.0/me/calendars?$top=100&$select=id,name';
  const listed: { id: string; name: string }[] = [];
  while (listUrl && budget.left > (range ? 1 : 0) && listed.length < MAX_CALENDARS) {
    if (a.provider === 'google') {
      const page: { items?: { id: string; summary?: string }[]; nextPageToken?: string } = await get(listUrl);
      listed.push(...(page.items ?? []).map((c) => ({ id: c.id, name: plain(c.summary, 200) })));
      listUrl = page.nextPageToken ? `https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=100&fields=items(id,summary),nextPageToken&pageToken=${encodeURIComponent(page.nextPageToken)}` : null;
    } else {
      const page: { value: { id: string; name: string }[]; '@odata.nextLink'?: string } = await get(listUrl);
      listed.push(...page.value.map((c) => ({ id: c.id, name: plain(c.name, 200) })));
      listUrl = page['@odata.nextLink'] ?? null;
    }
  }
  partial = !!listUrl || listed.length > MAX_CALENDARS;
  const unique = [...new Map(listed.map((calendar) => [calendar.id, calendar])).values()].slice(0, MAX_CALENDARS);
  if (!range) return { calendars: unique.map((calendar) => ({ ...calendar, events: [] })), partial };
  for (const cal of unique) {
    if (!budget.left || count >= MAX_EVENTS) { partial = true; break; }
    const events: CalendarEvent[] = [];
    const base = a.provider === 'google'
      ? `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${encodeURIComponent(range.start)}&timeMax=${encodeURIComponent(range.end)}&fields=items(id,htmlLink,location,summary,description,status,start,end),nextPageToken`
      : `https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(cal.id)}/calendarView?startDateTime=${encodeURIComponent(range.start)}&endDateTime=${encodeURIComponent(range.end)}&$top=250&$select=id,webLink,location,subject,bodyPreview,isCancelled,isAllDay,start,end,originalStartTimeZone`;
    let url: string | null = base;
    while (url && budget.left && count < MAX_EVENTS) {
      let normalized: (CalendarEvent | null)[];
      if (a.provider === 'google') {
        const page: { items?: GoogleEvent[]; nextPageToken?: string } = await get(url);
        normalized = (page.items ?? []).map((e) => googleEvent(e, a, cal.id));
        url = page.nextPageToken ? `${base}&pageToken=${encodeURIComponent(page.nextPageToken)}` : null;
      } else {
        const page: { value: GraphEvent[]; '@odata.nextLink'?: string } = await get(url);
        // UTC can shift an all-day date. Ask Graph to convert it back using its own Windows/IANA zone rules.
        const floating = new Map<string, GraphEvent>();
        const zones = new Set(page.value.filter((e) => e.isAllDay && e.originalStartTimeZone && e.originalStartTimeZone !== 'UTC').map((e) => e.originalStartTimeZone as string));
        for (const zone of zones) {
          if (!budget.left) { partial = true; break; }
          const local: { value: GraphEvent[] } = await get(url, zone);
          for (const e of local.value) if (e.isAllDay && e.originalStartTimeZone === zone) floating.set(e.id, e);
        }
        normalized = page.value.map((e) => {
          if (e.isAllDay && e.originalStartTimeZone && e.originalStartTimeZone !== 'UTC') return floating.has(e.id) ? graphEvent(floating.get(e.id) as GraphEvent, a, cal.id) : null;
          return graphEvent(e, a, cal.id);
        });
        url = page['@odata.nextLink'] ?? null;
      }
      for (const e of normalized) if (e && count < MAX_EVENTS && !events.some((v) => v.id === e.id)) { events.push(e); count++; }
    }
    if (url) partial = true;
    calendars.push({ ...cal, events });
  }
  return { calendars, partial };
}
