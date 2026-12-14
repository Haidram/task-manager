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

export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const status = ['new', 'converted', 'archived'].includes(ctx.url.searchParams.get('status') ?? '') ? ctx.url.searchParams.get('status') : 'new';
  const d = await db();
  const [items, counts] = await d.batch([
    d
      .prepare(
        `SELECT i.id, i.account_id, a.provider, a.email AS account_email, i.from_name, i.from_email, i.subject, i.snippet,
                i.web_url, i.received_at, i.status, i.task_id
         FROM inbox_items i JOIN mail_accounts a ON a.id = i.account_id
         WHERE i.user_id = ? AND i.status = ? ORDER BY i.received_at DESC LIMIT 200`,
      )
      .bind(user.id, status),
    d.prepare('SELECT status, COUNT(*) AS n FROM inbox_items WHERE user_id = ? GROUP BY status').bind(user.id),
  ]);
  const byStatus: Record<string, number> = { new: 0, converted: 0, archived: 0 };
  for (const r of (counts?.results ?? []) as { status: string; n: number }[]) byStatus[r.status] = r.n;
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
    counts: byStatus,
  });
};
