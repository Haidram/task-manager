import type { APIRoute } from 'astro';
import { validCalendarSource } from '../../lib/calendar';
import { requireUser } from '../../server/auth';
import { error, json, readJson, sameOrigin } from '../../server/http';
import { LIMITS, softRateLimit, tooManyRequests } from '../../server/ratelimit';
import { type ChangeSet, readChanges, readPage, saveChangesDetailed, validateChanges } from '../../server/userdata';

export const prerender = false;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The signed-in user's workspace. Every response includes `user`, so the app needs no separate /api/me call.
 * - `?since=<version>`: what changed after that sync version (`unchanged`, `reset`, or the changed tasks, deleted ids
 *   and the workspace settings).
 * - otherwise a full sync, one page at a time: `?after=<task id>` from the previous page's `next`.
 */
export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const q = ctx.url.searchParams;
  if (q.has('since')) {
    const since = Number(q.get('since'));
    if (!Number.isSafeInteger(since) || since < 0) return error(400, 'since must be a sync version.');
    return json({ user, ...(await readChanges(user.id, since)) });
  }
  const after = q.get('after');
  if (after !== null && !ID.test(after)) return error(400, 'Invalid page cursor.');
  return json({ user, ...(await readPage(user.id, after)) });
};

/** Save changes: { state?, upserts?: Task[], deletes?: string[], bases?: { [taskId]: version } }. */
export const POST: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const wait = await softRateLimit(`state:${user.id}`, LIMITS.state.limit, LIMITS.state.windowMs);
  if (wait) return tooManyRequests(wait);
  const changes = validateChanges(await readJson<ChangeSet>(ctx));
  if (typeof changes === 'string') return error(400, changes);
  if (changes.upserts.some((t) => typeof t.source === 'string' && t.source.startsWith('calendar:') && !validCalendarSource(t.source))) return error(400, 'Invalid calendar source.');
  let result: Awaited<ReturnType<typeof saveChangesDetailed>>;
  try { result = await saveChangesDetailed(user.id, changes); }
  catch (err) {
    // The unique source index arbitrates concurrent creates from different devices.
    if (!(err instanceof Error) || !err.message.includes('UNIQUE constraint failed: tasks.user_id, tasks.source')) throw err;
    result = await saveChangesDetailed(user.id, changes);
  }
  if (result.error) return error(413, result.error);
  return json({ ok: true, version: result.version, bumped: result.bumped, conflicts: result.conflicts, gone: result.gone });
};
