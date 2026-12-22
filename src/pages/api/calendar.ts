import type { APIRoute } from 'astro';
import { requireUser } from '../../server/auth';
import { ownedAccount } from '../../server/accounts';
import { CalendarError, fetchCalendars, validRange } from '../../server/calendar';
import { error, json } from '../../server/http';
import { softRateLimit, tooManyRequests } from '../../server/ratelimit';

export const prerender = false;
export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const range = { start: ctx.url.searchParams.get('start') ?? '', end: ctx.url.searchParams.get('end') ?? '' };
  const listOnly = ctx.url.searchParams.get('list') === '1';
  if (!listOnly && !validRange(range)) return error(400, 'Choose a valid date range of at most 43 days.');
  const account = await ownedAccount(user.id, ctx.url.searchParams.get('account') ?? '');
  if (!account) return error(404, 'Connected account not found.');
  if (!account.calendar_authorized || !account.calendar_enabled) return error(403, 'Enable and authorize Calendar in Settings.');
  const wait = await softRateLimit(`calendar:${user.id}`, 120, 10 * 60 * 1000);
  if (wait) return tooManyRequests(wait);
  try { return json({ userId: user.id, ...(await fetchCalendars(account, ctx.url.origin, listOnly ? undefined : range)) }); }
  catch (err) {
    if (err instanceof CalendarError) return json({ error: err.message, ...(err.status === 403 ? { code: 'calendar_authorization_required' } : {}) }, err.status, { 'retry-after': String(err.retryAfter) });
    return error(502, 'Calendar could not be reached. Try again later.');
  }
};
