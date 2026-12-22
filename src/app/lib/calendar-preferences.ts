import { useMemo, useState } from 'preact/hooks';
import { providerColor } from './calendar-view';
import type { MailAccount } from './inbox';

type Preference = { hidden?: boolean; color?: string; label?: string };
type Preferences = Record<string, Preference>;

function read(key: string): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

export function useCalendarPreferences(user: string | null) {
  const storageKey = user ? `tm:calendar-display:${user}` : '';
  const saved = useMemo(() => (user && storageKey ? read(storageKey) : {}), [storageKey, user]);
  const [session, setSession] = useState({ storageKey: '', prefs: {} as Preferences });
  const prefs = user && session.storageKey === storageKey ? session.prefs : saved;
  function change(keys: string[], patch: Preference, only?: string) {
    const next = { ...prefs };
    if (only?.startsWith('category:')) next.tasks = { hidden: false };
    for (const key of keys) next[key] = { ...next[key], ...patch, ...(only ? { hidden: key !== only } : {}) };
    if (!storageKey) return;
    setSession({ storageKey, prefs: next });
    if (user)
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* In-memory preferences still work. */
      }
  }
  return { prefs, visible: (key: string) => !prefs[key]?.hidden, change };
}

export function calendarSource<T extends Pick<MailAccount, 'id' | 'provider'>>(account: T, calendar: { id: string; name: string }, prefs: Preferences) {
  const key = JSON.stringify([account.provider, account.id, calendar.id]);
  const preference = prefs[key];
  const label = typeof preference?.label === 'string' ? preference.label.trim() : '';
  const color = /^#[a-f0-9]{6}$/i.test(preference?.color ?? '') ? preference.color : undefined;
  return {
    ...calendar,
    key,
    account,
    label: label || calendar.name || 'Unnamed calendar',
    color: color ?? providerColor(account.provider),
    customized: !!(label || color),
  };
}
