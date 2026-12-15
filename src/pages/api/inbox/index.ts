import type { APIRoute } from 'astro';
import { requireUser } from '../../../server/auth';
import { db } from '../../../server/db';
import { json } from '../../../server/http';

export const prerender = false;

interface ItemRow {
  id: string;
  account_id: string;
  provider: string;
  account_email: string;
  from_name: string;
  from_email: string;
  subject: string;
  snippet: string;
  web_url: string;
  received_at: number;
  status: string;
  task_id: string | null;
}

/** New-item count, read from the (user_id, status, …) index and capped so it never scans a large backlog. */
const BADGE_CAP = 999;
const NEW_COUNT_SQL = `SELECT COUNT(*) AS n FROM (SELECT 1 FROM inbox_items WHERE user_id = ? AND status = 'new' LIMIT ${BADGE_CAP})`;

/**
 * - `?counts=1`: only the number of new items (the sidebar badge): one capped index range, no item rows.
 * - otherwise up to 200 items with the given status, newest first, plus the new count.
 */
export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const d = await db();
  if (ctx.url.searchParams.has('counts')) {
    const row = await d.prepare(NEW_COUNT_SQL).bind(user.id).first<{ n: number }>();
    return json({ counts: { new: Number(row?.n ?? 0) } });
  }
  const status = ['new', 'converted', 'archived'].includes(ctx.url.searchParams.get('status') ?? '') ? ctx.url.searchParams.get('status') : 'new';
  const [items, count] = await d.batch([
    d
      .prepare(
        `SELECT i.id, i.account_id, a.provider, a.email AS account_email, i.from_name, i.from_email, i.subject, i.snippet,
                i.web_url, i.received_at, i.status, i.task_id
         FROM inbox_items i JOIN mail_accounts a ON a.id = i.account_id
         WHERE i.user_id = ? AND i.status = ? ORDER BY i.received_at DESC LIMIT 200`,
      )
      .bind(user.id, status),
    d.prepare(NEW_COUNT_SQL).bind(user.id),
  ]);
  return json({
    items: ((items?.results ?? []) as ItemRow[]).map((r) => ({
      id: r.id,
      accountId: r.account_id,
      provider: r.provider,
      accountEmail: r.account_email,
      fromName: r.from_name,
      fromEmail: r.from_email,
      subject: r.subject,
      snippet: r.snippet,
      webUrl: r.web_url,
      receivedAt: r.received_at,
      status: r.status,
      taskId: r.task_id,
    })),
    // Only the New count is shown in the UI; counting converted/archived would scan every item ever imported.
    counts: { new: Number((count?.results?.[0] as { n?: number } | undefined)?.n ?? 0) },
  });
};
