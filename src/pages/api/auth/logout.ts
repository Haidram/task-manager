import type { APIRoute } from 'astro';
import { destroySession } from '../../../server/auth';
import { error, json, sameOrigin } from '../../../server/http';

export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  await destroySession(ctx);
  return json({ ok: true });
};
