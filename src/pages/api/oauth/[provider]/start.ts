import type { APIRoute } from 'astro';
import { ownedAccount } from '../../../../server/accounts';
import { generateCodeVerifier, generateState } from 'arctic';
import { getUser } from '../../../../server/auth';
import { clientIp, LIMITS, rateLimit } from '../../../../server/ratelimit';
import { authorizationUrl, isConfigured, isProvider, OAUTH_COOKIE, type Purpose, safeNext } from '../../../../server/oauth';

export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const provider = ctx.params.provider;
  const requested = ctx.url.searchParams.get('purpose');
  const purpose: Purpose = requested === 'calendar' ? 'calendar' : requested === 'connect' ? 'connect' : 'login';
  const failTo = purpose !== 'login' ? '/app/settings?error=' : '/login?error=';
  if (await rateLimit(`oauth:${clientIp(ctx)}`, LIMITS.oauth.limit, LIMITS.oauth.windowMs)) return ctx.redirect(`${failTo}rate_limited`);
  if (!isProvider(provider)) return ctx.redirect(`${failTo}oauth_failed`);
  if (!isConfigured(provider)) return ctx.redirect(`${failTo}not_configured`);
  const user = purpose !== 'login' ? await getUser(ctx) : null;
  if (purpose !== 'login' && !user) return ctx.redirect('/login?next=/app/settings');
  const account = purpose === 'calendar' && user ? await ownedAccount(user.id, ctx.url.searchParams.get('account') ?? '') : null;
  if (purpose === 'calendar' && (!account || account.provider !== provider)) return ctx.redirect(`${failTo}oauth_failed`);

  const state = generateState();
  const verifier = generateCodeVerifier();
  const next = safeNext(ctx.url.searchParams.get('next'), purpose === 'connect' ? '/app/inbox' : '/app');
  ctx.cookies.set(OAUTH_COOKIE, btoa(JSON.stringify({ provider, purpose, state, verifier, next, userId: user?.id, accountId: account?.id })), {
    httpOnly: true,
    secure: ctx.url.protocol === 'https:',
    sameSite: 'lax',
    path: '/api/oauth',
    maxAge: 600,
  });
  const url = authorizationUrl(provider, purpose, ctx.url.origin, state, verifier);
  if (account) url.searchParams.set('login_hint', account.email);
  return ctx.redirect(url.toString());
};
