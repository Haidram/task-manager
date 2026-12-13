import type { APIRoute } from 'astro';
import { deleteUser, requireUser, SESSION_COOKIE } from '../../server/auth';
import { decrypt } from '../../server/crypto';
import { db } from '../../server/db';
import { error, json, sameOrigin } from '../../server/http';

export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  return json({ user });
};

/** Delete the signed-in account and everything stored for it. Revokes Gmail access where possible. */
export const DELETE: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const d = await db();
  const google = await d
    .prepare("SELECT refresh_token FROM mail_accounts WHERE user_id = ? AND provider = 'google' AND refresh_token IS NOT NULL")
    .bind(user.id)
    .all<{ refresh_token: string }>();
  await Promise.all(
    google.results.map(async (r) => {
      try {
        await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: await decrypt(r.refresh_token) }),
        });
      } catch {
        /* Best effort; the stored tokens are deleted either way. */
      }
    }),
  );
  await deleteUser(user.id);
  ctx.cookies.delete(SESSION_COOKIE, { path: '/' });
  return json({ ok: true });
};
