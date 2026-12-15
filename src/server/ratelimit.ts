import type { APIContext } from 'astro';
import { db, now } from './db';

/** The caller's IP as seen by Cloudflare. */
export function clientIp(ctx: APIContext): string {
  const ip = ctx.request.headers.get('cf-connecting-ip');
  if (ip) return ip;
  try {
    return ctx.clientAddress;
  } catch {
    return 'unknown';
  }
}

/**
 * Fixed-window rate limit backed by D1. Returns how many seconds to wait,
 * or 0 when the request is allowed.
 */
export async function rateLimit(key: string, limit: number, windowMs: number): Promise<number> {
  const t = now();
  const windowStart = t - (t % windowMs);
  const d = await db();
  const row = await d
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`,
    )
    .bind(key, windowStart)
    .first<{ count: number }>();
  // Occasionally clear out old windows so the table stays small.
  if (Math.random() < 0.01) await d.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(t - 24 * 60 * 60 * 1000).run();
  if ((row?.count ?? 0) <= limit) return 0;
  return Math.max(1, Math.ceil((windowStart + windowMs - t) / 1000));
}

export function tooManyRequests(retryAfter: number): Response {
  return new Response(JSON.stringify({ error: `Too many requests. Try again in ${retryAfter < 60 ? `${retryAfter} seconds` : `${Math.ceil(retryAfter / 60)} minutes`}.` }), {
    status: 429,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(retryAfter) },
  });
}

/** Limits used across the API. */
export const LIMITS = {
  /** OAuth start + callback, per IP. */
  oauth: { limit: 30, windowMs: 10 * 60 * 1000 },
  /** Mailbox syncs and filter changes (each calls Gmail/Graph), per user. */
  sync: { limit: 20, windowMs: 10 * 60 * 1000 },
  /** Task and workspace saves, per user (the app batches edits, so this is generous). */
  state: { limit: 600, windowMs: 10 * 60 * 1000 },
  /** Inbox item updates and other writes, per user. */
  write: { limit: 120, windowMs: 60 * 1000 },
} as const;

/**
 * Rate limit for frequent, cheap requests (task saves). Counts in this isolate's memory first and only asks D1 (one
 * row write per request) once the caller has used a tenth of the limit here within the window, so normal use costs
 * no D1 writes. A client spread over many isolates gets up to a tenth of the limit per isolate before the shared
 * counter applies, which is fine for a limit meant to stop runaway clients rather than to meter.
 */
const local = new Map<string, { windowStart: number; count: number }>();
export async function softRateLimit(key: string, limit: number, windowMs: number): Promise<number> {
  const t = now();
  const windowStart = t - (t % windowMs);
  let entry = local.get(key);
  if (!entry || entry.windowStart !== windowStart) {
    if (local.size > 5000) local.clear();
    entry = { windowStart, count: 0 };
    local.set(key, entry);
  }
  entry.count++;
  if (entry.count <= Math.ceil(limit / 10)) return 0;
  return rateLimit(key, limit, windowMs);
}
