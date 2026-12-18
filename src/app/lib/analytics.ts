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

/** What to aggregate: the last `days` days, or a custom `from`–`to` (local dates), optionally filtered. */
export interface AnalyticsRequest {
  days: number;
  from?: string;
  to?: string;
  /** Category id, or "none" for uncategorised. */
  category?: string;
  priority?: string;
  assignee?: string;
}

/** Query string for a request; also the cache key, so each range and filter combination is cached on its own. */
export function analyticsQuery(r: AnalyticsRequest): string {
  const p = new URLSearchParams();
  if (r.from && r.to) {
    p.set('from', r.from);
    p.set('to', r.to);
  } else p.set('days', String(r.days));
  for (const k of ['category', 'priority', 'assignee'] as const) if (r[k]) p.set(k, r[k] as string);
  return p.toString();
}

/** Keyed by account and query, so another account signed in later in the same tab never sees these figures. */
const memory = new Map<string, Cached>();
const storageKey = (query: string) => userScopedKey(`tm:analytics:${query}`);

/** Cached figures (this tab, or this browser session across page loads). */
function cached(query: string): Cached | null {
  const key = storageKey(query);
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

function store(query: string, c: Cached) {
  const key = storageKey(query);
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

async function fetchAnalytics(query: string, signal: AbortSignal): Promise<Analytics & { version: number }> {
  const res = await fetch(`/api/analytics?${query}&tz=${encodeURIComponent(timeZone())}`, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Could not load insights (${res.status}).`);
  return (await res.json()) as Analytics & { version: number };
}

/**
 * Server aggregates for a range and filters. Cached per browser session and keyed by the server's sync version,
 * so moving between pages costs no request unless something was saved (here or on another device) since.
 * `loading` is true while a request is in flight; `retry` sends it again after a failure.
 */
export function useAnalytics(request: AnalyticsRequest, enabled = true) {
  const query = analyticsQuery(request);
  const version = latestVersion.value;
  const [result, setResult] = useState<{ query: string; data: Analytics } | null>(() => {
    const hit = cached(query);
    return hit ? { query, data: hit.data } : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const hit = cached(query);
    if (hit) setResult({ query, data: hit.data });
    setError(null);
    if (!enabled || fresh(hit)) {
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    // Saves arrive in bursts while someone is working; wait for a pause before recomputing.
    const timer = setTimeout(
      async () => {
        try {
          const a = await fetchAnalytics(query, ctrl.signal);
          store(query, { data: a, version: a.version, day: dateKey(Date.now()), tz: timeZone() });
          setResult({ query, data: a });
        } catch (err) {
          if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load insights.');
        } finally {
          if (!ctrl.signal.aborted) setLoading(false);
        }
      },
      hit ? 1500 : 0,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, version, attempt, enabled]);

  return { data: result?.query === query ? result.data : null, error, loading, retry: () => setAttempt((n) => n + 1) };
}
