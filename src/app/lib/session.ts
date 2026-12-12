import { SELF_ID } from './types';

export const STATE_KEY = 'tm:state:v1';
export const SESSION_KEY = 'tm:session';

export interface Session {
  name: string;
  email: string;
}

export function readSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    return s?.email ? s : null;
  } catch {
    return null;
  }
}

/** Demo sign-in: remembers the user in this browser and updates their saved profile. */
export function signIn(session: Session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return;
    const state = JSON.parse(raw);
    state.profile = { ...state.profile, name: session.name, email: session.email };
    const me = state.members?.find((m: { id: string }) => m.id === SELF_ID);
    if (me) {
      me.name = session.name;
      me.email = session.email;
    }
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    /* Saved data is unreadable; the app will reseed on load. */
  }
}

export function signOut() {
  localStorage.removeItem(SESSION_KEY);
  window.location.href = '/login';
}
