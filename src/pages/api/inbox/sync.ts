import type { APIRoute } from 'astro';
import { requireUser } from '../../../server/auth';
import { db, now } from '../../../server/db';
import { error, json, readJson, sameOrigin } from '../../../server/http';
import { LIMITS, rateLimit, tooManyRequests } from '../../../server/ratelimit';
import { type AccountRow, Budget, syncAccount } from '../../../server/mail';
import { ACCOUNT_SELECT } from '../../../server/accounts';

export const prerender = false;

const MIN_INTERVAL_MS = 2 * 60 * 1000;

/**
 * Sync the user's mailboxes. Without `force`, mailboxes synced in the last 2 minutes are skipped.
 * Mailboxes run one after another against one subrequest budget (Free plan: 50 per invocation). When it runs out the
 * response says `more: true`; calling again continues where this call stopped (unfinished mailboxes stay due).
 */
export const POST: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const wait = await rateLimit(`sync:${user.id}`, LIMITS.sync.limit, LIMITS.sync.windowMs);
  if (wait) return tooManyRequests(wait);
  const body = await readJson<{ force?: boolean }>(ctx);
  const d = await db();
  const rows = await d.prepare(`${ACCOUNT_SELECT} WHERE a.user_id = ?`).bind(user.id).all<AccountRow>();
  const due = rows.results.filter((a) => a.email_enabled !== 0 && (body?.force || !a.last_sync_at || now() - a.last_sync_at > MIN_INTERVAL_MS));
  const budget = new Budget();
  const results: { id: string; email: string; added: number; error: string | null; more: boolean }[] = [];
  for (const a of due) results.push({ id: a.id, email: a.email, ...(await syncAccount(a, ctx.url.origin, budget)) });
  return json({
    synced: results.filter((r) => !r.more).length,
    more: results.some((r) => r.more),
    added: results.reduce((n, r) => n + r.added, 0),
    errors: results.filter((r) => r.error).map((r) => ({ id: r.id, email: r.email, error: r.error })),
  });
};
