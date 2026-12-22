import type { APIRoute } from 'astro';
import { ACCOUNT_SELECT, ownedAccount } from '../../../../server/accounts';
import type { OAuth2Tokens } from 'arctic';
import { createSession, getUser, isAllowed, upsertUser } from '../../../../server/auth';
import { encrypt, newId } from '../../../../server/crypto';
import { db, now } from '../../../../server/db';
import { type AccountRow, Budget, RECONNECT, SUBREQUEST_BUDGET, syncAccount } from '../../../../server/mail';
import { clientIp, LIMITS, rateLimit } from '../../../../server/ratelimit';
import { client, fetchIdentity, isProvider, OAUTH_COOKIE, type Provider, type Purpose, safeNext } from '../../../../server/oauth';

export const prerender = false;

interface Pending {
  userId?: string;
  accountId?: string;
  provider: Provider;
  purpose: Purpose;
  state: string;
  verifier: string;
  next: string;
}

function readPending(raw: string | undefined): Pending | null {
  if (!raw) return null;
  try {
    return JSON.parse(atob(raw)) as Pending;
  } catch {
    return null;
  }
}

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

function grantedMailAccess(provider: Provider, tokens: OAuth2Tokens): boolean {
  if (!tokens.hasScopes()) return true;
  const granted = tokens.scopes().map((s) => s.toLowerCase());
  return provider === 'google' ? granted.includes(GMAIL_SCOPE) : granted.some((s) => s.endsWith('mail.read'));
}

export const GET: APIRoute = async (ctx) => {
  const provider = ctx.params.provider;
  const pending = readPending(ctx.cookies.get(OAUTH_COOKIE)?.value);
  ctx.cookies.delete(OAUTH_COOKIE, { path: '/api/oauth' });
  const failTo = pending?.purpose !== 'login' ? '/app/settings?error=' : '/login?error=';
  if (await rateLimit(`oauth:${clientIp(ctx)}`, LIMITS.oauth.limit, LIMITS.oauth.windowMs)) return ctx.redirect(`${failTo}rate_limited`);

  const state = ctx.url.searchParams.get('state');
  const code = ctx.url.searchParams.get('code');
  if (ctx.url.searchParams.get('error')) return ctx.redirect(`${failTo}denied`);
  if (!isProvider(provider) || !pending || pending.provider !== provider || !state || !code || state !== pending.state) {
    return ctx.redirect(`${failTo}oauth_failed`);
  }

  let tokens: OAuth2Tokens;
  try {
    tokens = await client(provider, ctx.url.origin).validateAuthorizationCode(code, pending.verifier);
  } catch {
    return ctx.redirect(`${failTo}oauth_failed`);
  }

  let identity: Awaited<ReturnType<typeof fetchIdentity>>;
  try {
    identity = await fetchIdentity(provider, tokens);
  } catch {
    return ctx.redirect(`${failTo}oauth_failed`);
  }
  if (!identity.email || !identity.verified) return ctx.redirect(`${failTo}unverified`);

  if (pending.purpose === 'login') {
    if (!isAllowed(identity.email)) return ctx.redirect('/login?error=not_allowed');
    const user = await upsertUser(provider, identity.id, identity.email, identity.name);
    await createSession(ctx, user.id);
    return ctx.redirect(safeNext(pending.next, '/app'));
  }

  // Connecting a mailbox to the signed-in user.
  const user = await getUser(ctx);
  if (!user) return ctx.redirect('/login?next=/app/settings');
  if (pending.userId !== user.id) return ctx.redirect('/app/settings?error=oauth_failed');
  if (pending.purpose === 'calendar') {
    const account = await ownedAccount(user.id, pending.accountId ?? '');
    if (!account || account.provider !== provider || account.email !== identity.email.toLowerCase()) return ctx.redirect('/app/settings?error=account_mismatch');
    const granted = tokens.hasScopes() ? tokens.scopes().map((s) => s.toLowerCase()) : [];
    const hasCalendar = provider === 'google'
      ? ['https://www.googleapis.com/auth/calendar.events.readonly', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'].every((s) => granted.includes(s))
      : granted.some((s) => s === 'calendars.read' || s === 'https://graph.microsoft.com/calendars.read');
    if (!hasCalendar || !grantedMailAccess(provider, tokens)) return ctx.redirect('/app/settings?error=calendar_permission');
    if (!tokens.hasRefreshToken() && !account.refresh_token) return ctx.redirect('/app/settings?error=no_refresh');
    const d = await db();
    await d.batch([
      d.prepare('UPDATE mail_accounts SET access_token = ?, refresh_token = ?, expires_at = ?, last_error = CASE WHEN last_error = ? THEN NULL ELSE last_error END WHERE id = ? AND user_id = ?').bind(await encrypt(tokens.accessToken()), tokens.hasRefreshToken() ? await encrypt(tokens.refreshToken()) : account.refresh_token, tokens.accessTokenExpiresAt().getTime(), RECONNECT, account.id, user.id),
      d.prepare('INSERT INTO integration_settings (account_id, calendar_enabled, calendar_authorized) VALUES (?, 1, 1) ON CONFLICT(account_id) DO UPDATE SET calendar_enabled = 1, calendar_authorized = 1').bind(account.id),
    ]);
    return ctx.redirect('/app/settings?connected=calendar');
  }
  if (!grantedMailAccess(provider, tokens)) return ctx.redirect('/app/settings?error=mail_permission');
  if (!tokens.hasRefreshToken()) return ctx.redirect('/app/settings?error=no_refresh');

  const d = await db();
  const t = now();
  const access = await encrypt(tokens.accessToken());
  const refresh = await encrypt(tokens.refreshToken());
  const expires = tokens.accessTokenExpiresAt().getTime();
  const email = identity.email.toLowerCase();
  await d
    .prepare(
      `INSERT INTO mail_accounts (id, user_id, provider, email, access_token, refresh_token, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, provider, email) DO UPDATE SET
         access_token = excluded.access_token, refresh_token = excluded.refresh_token,
         expires_at = excluded.expires_at, last_error = NULL`,
    )
    .bind(newId(), user.id, provider, email, access, refresh, expires, t)
    .run();
  const account = await d
    .prepare(`${ACCOUNT_SELECT} WHERE a.user_id = ? AND a.provider = ? AND a.email = ?`)
    .bind(user.id, provider, email)
    .first<AccountRow>();
  // The token exchange and profile lookup above already used subrequests; the Inbox page finishes any remainder.
  if (account) await syncAccount(account, ctx.url.origin, new Budget(SUBREQUEST_BUDGET - 5));
  return ctx.redirect(`${safeNext(pending.next, '/app/inbox')}${pending.next.includes('?') ? '&' : '?'}connected=${provider}`);
};
