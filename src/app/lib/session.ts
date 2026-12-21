import { invalidateCalendar } from './calendar-privacy';
/** The signed-in user, as returned by the server. */
export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

/** Before IndexedDB, the workspace copy lived in localStorage under these keys; read once to migrate, then removed. */
export const LEGACY_STATE_KEY = 'tm:state:v1';
export const stateKey = (userId: string) => `tm:state:v1:${userId}`;
/** Which account's local copy to open before the server answers. Cleared on the sign-in page. */
export const LAST_USER_KEY = 'tm:user';

/**
 * A browser-storage key scoped to the signed-in account (the last user this browser opened), so caches never leak
 * between accounts that share a tab. Null when no account is known: callers then skip caching.
 */
export function userScopedKey(prefix: string): string | null {
  try {
    const u = JSON.parse(localStorage.getItem(LAST_USER_KEY) ?? 'null') as { id?: unknown } | null;
    return u && typeof u.id === 'string' ? `${prefix}:${u.id}` : null;
  } catch {
    return null;
  }
}

/** Returns the signed-in user, or null when not signed in. */
export async function fetchMe(): Promise<SessionUser | null> {
  const res = await fetch('/api/me', { credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (res.status === 401) { invalidateCalendar(); return null; }
  if (!res.ok) throw new Error(`Could not check your session (${res.status}).`);
  return ((await res.json()) as { user: SessionUser }).user;
}

export async function signOut() {
  invalidateCalendar();
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.href = '/login';
  }
}
