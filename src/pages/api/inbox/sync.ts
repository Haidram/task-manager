import type { APIRoute } from 'astro';
import { requireUser } from '../../../server/auth';
import { db, now } from '../../../server/db';
import { error, json, readJson, sameOrigin } from '../../../server/http';
import { LIMITS, rateLimit, tooManyRequests } from '../../../server/ratelimit';
import { type AccountRow, syncAccount } from '../../../server/mail';

export const prerender = false;

const MIN_INTERVAL_MS = 2 * 60 * 1000;

/** Sync the user's mailboxes. Without `force`, mailboxes synced in the last 2 minutes are skipped. */
export const POST: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const wait = await rateLimit(`sync:${user.id}`, LIMITS.sync.limit, LIMITS.sync.windowMs);
  if (wait) return tooManyRequests(wait);
  const body = await readJson<{ force?: boolean }>(ctx);
  const d = await db();
  const rows = await d.prepare('SELECT * FROM mail_accounts WHERE user_id = ?').bind(user.id).all<AccountRow>();
  const due = rows.results.filter((a) => body?.force || !a.last_sync_at || now() - a.last_sync_at > MIN_INTERVAL_MS);
  const results = await Promise.all(due.map((a) => syncAccount(a, ctx.url.origin).then((r) => ({ id: a.id, email: a.email, ...r }))));
  return json({
    synced: results.length,
    added: results.reduce((n, r) => n + r.added, 0),
    errors: results.filter((r) => r.error).map((r) => ({ id: r.id, email: r.email, error: r.error })),
  });
};
