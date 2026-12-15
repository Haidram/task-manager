import type { APIRoute } from 'astro';
import { isTimeZone, MAX_ANALYTICS_DAYS, readAnalytics } from '../../server/analytics';
import { requireUser } from '../../server/auth';
import { db, now } from '../../server/db';
import { error, json } from '../../server/http';

export const prerender = false;

/**
 * Aggregates for Home and Insights.
 * Query: days (1–365, default 30): the current period, ending today; tz (IANA zone, default UTC): defines "day".
 */
export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const q = ctx.url.searchParams;
  const days = q.has('days') ? Number(q.get('days')) : 30;
  const tz = q.get('tz') ?? 'UTC';
  if (!Number.isInteger(days) || days < 1 || days > MAX_ANALYTICS_DAYS) return error(400, `days must be between 1 and ${MAX_ANALYTICS_DAYS}.`);
  if (!isTimeZone(tz)) return error(400, 'Unknown time zone.');
  return json(await readAnalytics(await db(), user.id, { tz, days, now: now() }));
};
