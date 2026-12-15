import { useEffect, useState } from 'preact/hooks';
import type { Analytics } from '../../server/analytics';
import { serverRevision } from './store';

export type { Analytics, Breakdown, PeriodSummary } from '../../server/analytics';

/** The browser's IANA time zone: the server uses it to decide which calendar day each completion falls on. */
export function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

const cache = new Map<number, Analytics>();

async function fetchAnalytics(days: number, signal: AbortSignal): Promise<Analytics> {
  const res = await fetch(`/api/analytics?days=${days}&tz=${encodeURIComponent(timeZone())}`, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Could not load insights (${res.status}).`);
  return (await res.json()) as Analytics;
}

/**
 * Server aggregates for the last `days` days. Shows the last result at once and refetches when the
 * server's copy changes (after a save syncs), debounced so a burst of edits costs one request.
 */
export function useAnalytics(days: number) {
  const rev = serverRevision.value;
  const [data, setData] = useState<Analytics | null>(() => cache.get(days) ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    setData(cache.get(days) ?? null);
    const timer = setTimeout(
      async () => {
        try {
          const a = await fetchAnalytics(days, ctrl.signal);
          cache.set(days, a);
          setData(a);
          setError(null);
        } catch (err) {
          if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load insights.');
        }
      },
      rev && cache.has(days) ? 1500 : 0,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [days, rev]);

  return { data: data?.days === days ? data : null, error };
}
