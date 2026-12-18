import type { APIRoute } from 'astro';
import { dayOfKey, isTimeZone, MAX_ANALYTICS_DAYS, readAnalytics } from '../../server/analytics';
import { requireUser } from '../../server/auth';
import { db, now } from '../../server/db';
import { error, json } from '../../server/http';

export const prerender = false;

const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
/** Furthest back a custom range may end, in days (history is kept about 400 days). */
const MAX_LOOKBACK_DAYS = 400;

/**
 * Aggregates for Home and Insights.
 * Query: days (1–365, default 30): the current period, ending today; tz (IANA zone, default UTC): defines "day".
 * Optional: from & to (YYYY-MM-DD, local dates, at most 365 days, replacing days); category (id, or "none" for
 * uncategorised), priority and assignee filters. Each is optional and the response shape is unchanged.
 */
export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const q = ctx.url.searchParams;
  let days = q.has('days') ? Number(q.get('days')) : 30;
  const tz = q.get('tz') ?? 'UTC';
  if (!isTimeZone(tz)) return error(400, 'Unknown time zone.');
  let end: number | undefined;
  if (q.has('from') || q.has('to')) {
    const from = dayOfKey(q.get('from') ?? '');
    const to = dayOfKey(q.get('to') ?? '');
    if (from == null || to == null || to < from) return error(400, 'from and to must be dates (YYYY-MM-DD), from on or before to.');
    if (to - from + 1 > MAX_ANALYTICS_DAYS) return error(400, `A custom range can cover at most ${MAX_ANALYTICS_DAYS} days.`);
    if (to < Math.floor(now() / 86_400_000) - MAX_LOOKBACK_DAYS) return error(400, 'That range is too far back.');
    days = to - from + 1;
    end = to;
  }
  if (!Number.isInteger(days) || days < 1 || days > MAX_ANALYTICS_DAYS) return error(400, `days must be between 1 and ${MAX_ANALYTICS_DAYS}.`);
  const text = (k: string) => {
    const v = q.get(k);
    return v && v.length <= 64 ? v : null;
  };
  const category = q.get('category') === 'none' ? '' : text('category');
  const priority = text('priority');
  if (priority && !PRIORITIES.includes(priority)) return error(400, 'Unknown priority.');
  const filter = { category, priority, assignee: text('assignee') };
  return json(await readAnalytics(await db(), user.id, { tz, days, now: now(), end, filter }));
};
