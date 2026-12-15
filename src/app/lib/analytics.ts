import { useEffect, useState } from 'preact/hooks';
import type { Analytics } from '../../server/analytics';
import { dateKey } from './dates';
import { userScopedKey } from './session';
import { latestVersion } from './store';

export type { Analytics, Breakdown, PeriodSummary } from '../../server/analytics';

/** The browser's IANA time zone: the server uses it to decide which calendar day each completion falls on. */
export function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

interface Cached {
  data: Analytics;
  /** Server sync version the figures were computed at, and the local day and zone they're for. */
  version: number;
  day: string;
  tz: string;
}

/** Keyed by account and range, so another account signed in later in the same tab never sees these figures. */
const memory = new Map<string, Cached>();
const storageKey = (days: number) => userScopedKey(`tm:analytics:${days}`);

/** Cached figures (this tab, or this browser session across page loads). */
function cached(days: number): Cached | null {
  const key = storageKey(days);
  if (!key) return null;
  const hit = memory.get(key);
  if (hit) return hit;
  try {
    const c = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Cached | null;
    if (c) memory.set(key, c);
    return c;
  } catch {
    return null;
  }
}

function store(days: number, c: Cached) {
  const key = storageKey(days);
  if (!key) return;
  memory.set(key, c);
  try {
    sessionStorage.setItem(key, JSON.stringify(c));
  } catch {
    /* Storage full or unavailable: the in-memory copy still works. */
  }
}

/** Still valid: nothing was saved since, and it's the same day in the same zone. */
const fresh = (c: Cached | null) => !!c && c.version >= latestVersion.value && c.day === dateKey(Date.now()) && c.tz === timeZone();

async function fetchAnalytics(days: number, signal: AbortSignal): Promise<Analytics & { version: number }> {
  const res = await fetch(`/api/analytics?days=${days}&tz=${encodeURIComponent(timeZone())}`, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Could not load insights (${res.status}).`);
  return (await res.json()) as Analytics & { version: number };
}

/**
 * Server aggregates for the last `days` days. Cached per browser session and keyed by the server's sync version,
 * so moving between pages costs no request unless something was saved (here or on another device) since.
 */
export function useAnalytics(days: number) {
  const version = latestVersion.value;
  const [data, setData] = useState<Analytics | null>(() => cached(days)?.data ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const hit = cached(days);
    setData(hit?.data ?? null);
    if (fresh(hit)) return;
    const ctrl = new AbortController();
    // Saves arrive in bursts while someone is working; wait for a pause before recomputing.
    const timer = setTimeout(
      async () => {
        try {
          const a = await fetchAnalytics(days, ctrl.signal);
          store(days, { data: a, version: a.version, day: dateKey(Date.now()), tz: timeZone() });
          setData(a);
          setError(null);
        } catch (err) {
          if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load insights.');
        }
      },
      hit ? 1500 : 0,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [days, version]);

  return { data: data?.days === days ? data : null, error };
}
