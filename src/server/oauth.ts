import { decodeIdToken, Google, MicrosoftEntraId, type OAuth2Tokens } from 'arctic';
import { env } from 'cloudflare:workers';

export type Provider = 'google' | 'microsoft';
export type Purpose = 'login' | 'connect' | 'calendar';

export const PROVIDERS: Provider[] = ['google', 'microsoft'];

/** Short-lived cookie holding OAuth state and the PKCE verifier between start and callback. */
export const OAUTH_COOKIE = 'tm_oauth';

/** Only allow redirects back into the app. */
export function safeNext(v: string | null | undefined, fallback: string): string {
  return v?.startsWith('/app') && !v.startsWith('//') ? v : fallback;
}

export function isProvider(v: unknown): v is Provider {
  return v === 'google' || v === 'microsoft';
}

export function isConfigured(p: Provider): boolean {
  return p === 'google' ? !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) : !!(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET);
}

export function redirectUri(p: Provider, origin: string): string {
  return `${origin}/api/oauth/${p}/callback`;
}

export function client(p: Provider, origin: string): Google | MicrosoftEntraId {
  return p === 'google'
    ? new Google(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, redirectUri(p, origin))
    : // "common" accepts both work/school and personal Microsoft accounts (Outlook.com, Hotmail).
      new MicrosoftEntraId('common', env.MICROSOFT_CLIENT_ID, env.MICROSOFT_CLIENT_SECRET, redirectUri(p, origin));
}

/** Sign-in asks only for identity. Connecting a mailbox adds read-only mail access and a refresh token. */
export function scopes(p: Provider, purpose: Purpose): string[] {
  if (purpose === 'calendar') return [...scopes(p, 'connect'), ...(p === 'google' ? ['https://www.googleapis.com/auth/calendar.events.readonly', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'] : ['Calendars.Read'])];
  if (p === 'google') {
    const base = ['openid', 'email', 'profile'];
    return purpose === 'connect' ? [...base, 'https://www.googleapis.com/auth/gmail.readonly'] : base;
  }
  const base = ['openid', 'profile', 'email', 'User.Read'];
  return purpose === 'connect' ? [...base, 'offline_access', 'Mail.Read'] : base;
}

export function authorizationUrl(p: Provider, purpose: Purpose, origin: string, state: string, verifier: string): URL {
  const url = client(p, origin).createAuthorizationURL(state, verifier, scopes(p, purpose));
  if (p === 'google' && purpose !== 'login') {
    url.searchParams.set('include_granted_scopes', 'true');
    // Needed to receive a refresh token so the mailbox can sync later.
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
  } else {
    url.searchParams.set('prompt', 'select_account');
  }
  return url;
}

export interface Identity {
  id: string;
  email: string;
  name: string;
  verified: boolean;
}

export async function fetchIdentity(p: Provider, tokens: OAuth2Tokens): Promise<Identity> {
  if (p === 'google') {
    const claims = decodeIdToken(tokens.idToken()) as { sub: string; email?: string; email_verified?: boolean; name?: string };
    return { id: claims.sub, email: claims.email ?? '', name: claims.name ?? '', verified: claims.email_verified === true };
  }
  const res = await fetch('https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName', {
    headers: { authorization: `Bearer ${tokens.accessToken()}` },
  });
  if (!res.ok) throw new Error(`Microsoft profile request failed (${res.status}).`);
  const me = (await res.json()) as { id: string; displayName?: string; mail?: string | null; userPrincipalName?: string };
  // Use userPrincipalName, not `mail`: an organisation admin can set `mail` to any address, but the
  // UPN must use a domain the organisation has verified (and is the account email for personal accounts).
  // Guest-style UPNs (#EXT#) are not a reliable email, so treat them as unverified.
  const upn = me.userPrincipalName ?? '';
  const verified = !!upn && !upn.includes('#EXT#') && upn.includes('@');
  return { id: me.id, email: verified ? upn : me.mail || '', name: me.displayName ?? '', verified };
}
