import type { APIRoute } from 'astro';
import { ownedAccount } from '../../../server/accounts';
import { requireUser } from '../../../server/auth';
import { decrypt } from '../../../server/crypto';
import { db } from '../../../server/db';
import { error, json, readJson, sameOrigin } from '../../../server/http';
import { LIMITS, rateLimit, tooManyRequests } from '../../../server/ratelimit';
import { type AccountRow, publicAccount, syncAccount } from '../../../server/mail';

export const prerender = false;

async function load(userId: string, id: string | undefined) {
  if (!id) return null;
  return ownedAccount(userId, id);
}

/** Change which messages are imported: starred/flagged, or a label/folder by name. */
export const PATCH: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const wait = await rateLimit(`sync:${user.id}`, LIMITS.sync.limit, LIMITS.sync.windowMs);
  if (wait) return tooManyRequests(wait);
  const account = await load(user.id, ctx.params.id);
  if (!account) return error(404, 'Mailbox not found.');
  const body = await readJson<{ filterMode?: string; filterValue?: string; emailEnabled?: boolean; calendarEnabled?: boolean; label?: string }>(ctx);
  if (body && ('emailEnabled' in body || 'calendarEnabled' in body || 'label' in body)) {
    if (
      ('emailEnabled' in body && typeof body.emailEnabled !== 'boolean') ||
      ('calendarEnabled' in body && typeof body.calendarEnabled !== 'boolean') ||
      ('label' in body && typeof body.label !== 'string')
    ) return error(400, 'Invalid integration setting.');
    if (body.calendarEnabled && !account.calendar_authorized) return error(403, 'Authorize Calendar access first.');
    const email = body.emailEnabled === undefined ? null : Number(body.emailEnabled);
    const calendar = body.calendarEnabled === undefined ? null : Number(body.calendarEnabled);
    const label = body.label === undefined ? null : body.label.trim().slice(0, 40);
    const settings = await (await db())
      .prepare(`INSERT INTO integration_settings (account_id, email_enabled, calendar_enabled, label)
        VALUES (?1, COALESCE(?2, 1), COALESCE(?3, 0), COALESCE(?4, ''))
        ON CONFLICT(account_id) DO UPDATE SET
          email_enabled = COALESCE(?2, email_enabled),
          calendar_enabled = COALESCE(?3, calendar_enabled),
          label = COALESCE(?4, label)
        RETURNING email_enabled, calendar_enabled, calendar_authorized, label`)
      .bind(account.id, email, calendar, label)
      .first<Pick<AccountRow, 'email_enabled' | 'calendar_enabled' | 'calendar_authorized' | 'label'>>();
    return json({ account: publicAccount({ ...account, ...settings }) });
  }
  const mode = body?.filterMode === 'label' ? 'label' : 'starred';
  const value = (body?.filterValue ?? '').trim().slice(0, 100);
  if (mode === 'label' && !value) return error(400, account.provider === 'google' ? 'Enter a Gmail label name.' : 'Enter an Outlook folder name.');
  const d = await db();
  await d.prepare('UPDATE mail_accounts SET filter_mode = ?, filter_value = ? WHERE id = ? AND user_id = ?').bind(mode, mode === 'label' ? value : '', account.id, user.id).run();
  const updated = { ...account, filter_mode: mode, filter_value: mode === 'label' ? value : '' } as AccountRow;
  const result = await syncAccount(updated, ctx.url.origin);
  const fresh = (await load(user.id, account.id)) ?? updated;
  return json({ account: publicAccount(fresh), ...result });
};

/** Disconnect: revoke access where supported, then delete the tokens and imported items. */
export const DELETE: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx)) return error(403, 'Cross-site request blocked.');
  const user = await requireUser(ctx);
  if (user instanceof Response) return user;
  const account = await load(user.id, ctx.params.id);
  if (!account) return error(404, 'Mailbox not found.');
  if (account.provider === 'google' && account.refresh_token) {
    try {
      const token = await decrypt(account.refresh_token);
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }),
      });
    } catch {
      /* Revocation is best effort; the stored tokens are deleted either way. */
    }
  }
  const d = await db();
  await d.batch([
    d.prepare('DELETE FROM inbox_items WHERE account_id = ? AND user_id = ?').bind(account.id, user.id),
    d.prepare('DELETE FROM mail_accounts WHERE id = ? AND user_id = ?').bind(account.id, user.id),
  ]);
  return json({ ok: true });
};
