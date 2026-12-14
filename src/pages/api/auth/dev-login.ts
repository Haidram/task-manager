import type { APIRoute } from 'astro';
import { createSession, upsertUser } from '../../../server/auth';
import { error, json, readJson, sameOrigin } from '../../../server/http';

export const prerender = false;

/** Local development only: sign in with a name and email. Disabled in production builds. */
export const POST: APIRoute = async (ctx) => {
  if (!import.meta.env.DEV) return error(404, 'Not found.');
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const body = await readJson<{ name?: string; email?: string }>(ctx);
  const email = body?.email?.trim().toLowerCase() ?? '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error(400, 'Enter a valid email.');
  const user = await upsertUser('dev', email, email, body?.name?.trim() || email);
  await createSession(ctx, user.id);
  return json({ user });
};
