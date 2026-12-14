import type { APIRoute } from 'astro';
import { requireUser } from '../../../server/auth';
import { db } from '../../../server/db';
import { json } from '../../../server/http';
import { type AccountRow, publicAccount } from '../../../server/mail';
import { isConfigured } from '../../../server/oauth';

export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const d = await db();
  const rows = await d.prepare('SELECT * FROM mail_accounts WHERE user_id = ? ORDER BY created_at').bind(user.id).all<AccountRow>();
  return json({
    accounts: rows.results.map(publicAccount),
    available: { google: isConfigured('google'), microsoft: isConfigured('microsoft') },
  });
};
