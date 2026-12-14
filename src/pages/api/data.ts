import type { APIRoute } from 'astro';
import { requireUser } from '../../server/auth';
import { error, json, readJson, sameOrigin } from '../../server/http';
import { LIMITS, rateLimit, tooManyRequests } from '../../server/ratelimit';
import { type ChangeSet, loadUserData, saveChanges, validateChanges } from '../../server/userdata';

export const prerender = false;

/** The signed-in user's tasks and workspace data. */
export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  return json(await loadUserData(user.id));
};

/** Save changes: { state?, upserts?: Task[], deletes?: string[] }. */
export const POST: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const wait = await rateLimit(`state:${user.id}`, LIMITS.state.limit, LIMITS.state.windowMs);
  if (wait) return tooManyRequests(wait);
  const changes = validateChanges(await readJson<ChangeSet>(ctx));
  if (typeof changes === 'string') return error(400, changes);
  const problem = await saveChanges(user.id, changes);
  if (problem) return error(413, problem);
  return json({ ok: true });
};
