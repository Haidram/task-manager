import type { APIRoute } from 'astro';
import { generateCodeVerifier, generateState } from 'arctic';
import { getUser } from '../../../../server/auth';
import { clientIp, LIMITS, rateLimit } from '../../../../server/ratelimit';
import { authorizationUrl, isConfigured, isProvider, OAUTH_COOKIE, type Purpose, safeNext } from '../../../../server/oauth';

export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const provider = ctx.params.provider;
  const purpose: Purpose = ctx.url.searchParams.get('purpose') === 'connect' ? 'connect' : 'login';
  const failTo = purpose === 'connect' ? '/app/settings?error=' : '/login?error=';
  if (await rateLimit(`oauth:${clientIp(ctx)}`, LIMITS.oauth.limit, LIMITS.oauth.windowMs)) return ctx.redirect(`${failTo}rate_limited`);
  if (!isProvider(provider)) return ctx.redirect(`${failTo}oauth_failed`);
  if (!isConfigured(provider)) return ctx.redirect(`${failTo}not_configured`);
  if (purpose === 'connect' && !(await getUser(ctx))) return ctx.redirect('/login?next=/app/settings');

  const state = generateState();
  const verifier = generateCodeVerifier();
  const next = safeNext(ctx.url.searchParams.get('next'), purpose === 'connect' ? '/app/inbox' : '/app');
  ctx.cookies.set(OAUTH_COOKIE, btoa(JSON.stringify({ provider, purpose, state, verifier, next })), {
    httpOnly: true,
    secure: ctx.url.protocol === 'https:',
    sameSite: 'lax',
    path: '/api/oauth',
    maxAge: 600,
  });
  return ctx.redirect(authorizationUrl(provider, purpose, ctx.url.origin, state, verifier).toString());
};
