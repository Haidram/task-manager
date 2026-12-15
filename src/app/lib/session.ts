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

/** Returns the signed-in user, or null when not signed in. */
export async function fetchMe(): Promise<SessionUser | null> {
  const res = await fetch('/api/me', { credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Could not check your session (${res.status}).`);
  return ((await res.json()) as { user: SessionUser }).user;
}

export async function signOut() {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.href = '/login';
  }
}
