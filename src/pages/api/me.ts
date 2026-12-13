import type { APIRoute } from 'astro';
import { requireUser } from '../../server/auth';
import { json } from '../../server/http';

export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  return json({ user });
};
