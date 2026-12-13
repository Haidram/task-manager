import type { APIRoute } from 'astro';
import { requireUser } from '../../../server/auth';
import { db } from '../../../server/db';
import { error, json, readJson, sameOrigin } from '../../../server/http';
import { LIMITS, rateLimit, tooManyRequests } from '../../../server/ratelimit';

export const prerender = false;

/** Update an inbox item's status: new, converted (with the created task's id) or archived. */
export const PATCH: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const wait = await rateLimit(`write:${user.id}`, LIMITS.write.limit, LIMITS.write.windowMs);
  if (wait) return tooManyRequests(wait);
  const body = await readJson<{ status?: string; taskId?: string | null }>(ctx);
  const status = body?.status;
  if (status !== 'new' && status !== 'converted' && status !== 'archived') return error(400, 'Status must be new, converted or archived.');
  const taskId = status === 'converted' ? (body?.taskId ?? '').slice(0, 64) || null : null;
  const d = await db();
  const res = await d.prepare('UPDATE inbox_items SET status = ?, task_id = ? WHERE id = ? AND user_id = ?').bind(status, taskId, ctx.params.id ?? '', user.id).run();
  if (!res.meta.changes) return error(404, 'Inbox item not found.');
  return json({ ok: true });
};
