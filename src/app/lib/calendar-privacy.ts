import { signal } from '@preact/signals';
import { cacheKeys, clearCalendarCache, readCalendarCache } from './calendar-cache';

export const calendarUser = signal<string | null>(null);
export const calendarEpoch = signal(0);
const INVALIDATE = 'tm:calendar:invalidate';
const OWNER = 'tm:calendar:owner';
let listening = false;
let channel: BroadcastChannel | undefined;
function receive(message: { userId?: string; accountId?: string }) {
  try { clearCalendarCache(localStorage, message.userId, message.accountId); } catch { /* optional storage */ }
  calendarEpoch.value++;
  if (!message.accountId) calendarUser.value = null;
}
export function initCalendarPrivacy() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('tm:calendar:privacy');
    channel.onmessage = (e) => receive(e.data);
  }
  window.addEventListener('storage', (e) => {
    if (e.key === INVALIDATE && e.newValue) { try { receive(JSON.parse(e.newValue)); } catch { /* malformed */ } }
    if (e.key === 'tm:user' && e.newValue !== e.oldValue) receive({});
  });
}
export function invalidateCalendar(userId?: string, accountId?: string) {
  initCalendarPrivacy();
  const message = { userId, accountId, at: Date.now() };
  receive(message);
  channel?.postMessage(message);
  try { localStorage.setItem(INVALIDATE, JSON.stringify(message)); } catch { /* BroadcastChannel fallback */ }
}
/** Called only with identity returned by an authenticated backend response. */
export function verifyCalendarUser(id: string) {
  initCalendarPrivacy();
  try {
    const previous = localStorage.getItem(OWNER);
    if (previous && previous !== id) invalidateCalendar();
    localStorage.setItem(OWNER, id);
    for (const key of cacheKeys(localStorage)) readCalendarCache(localStorage, key);
  } catch { /* No persistent caching. */ }
  calendarUser.value = id;
}
