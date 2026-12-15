import type { APIRoute } from 'astro';
import { requireUser } from '../../server/auth';
import { db, now } from '../../server/db';
import { readHistory } from '../../server/history';
import { error, json } from '../../server/http';

export const prerender = false;

const DAY = 24 * 60 * 60 * 1000;
const MAX_RANGE = 400 * DAY;

/**
 * The signed-in user's task history and completed occurrences, newest first.
 * Query: since, until (UTC ms; default the last 30 days), task (optional id), limit (1–5000, default 1000).
 */
export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const q = ctx.url.searchParams;
  const t = now();
  const until = q.has('until') ? Number(q.get('until')) : t + DAY;
  const since = q.has('since') ? Number(q.get('since')) : t - 30 * DAY;
  const limit = q.has('limit') ? Number(q.get('limit')) : 1000;
  const task = q.get('task') ?? undefined;
  if (!Number.isFinite(since) || !Number.isFinite(until) || since >= until) return error(400, 'since and until must be timestamps with since < until.');
  if (until - since > MAX_RANGE) return error(400, 'Ask for at most 400 days at a time.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) return error(400, 'limit must be between 1 and 5000.');
  if (task !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(task)) return error(400, 'Invalid task id.');
  return json(await readHistory(await db(), user.id, { since, until, limit, taskId: task }));
};
