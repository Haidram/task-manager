import { db, now } from './db';
import { purgeTrash } from './history';

const DAY = 24 * 60 * 60 * 1000;
/** Deletion records are kept this long; a device that hasn't synced for longer does one full sync instead. */
export const TOMBSTONE_RETENTION_MS = 90 * DAY;
/**
 * Task history and repeating-task occurrences older than this are deleted. Insights covers at most a year, so 400 days
 * keeps every current-period figure; only the "previous year" comparison of the 1-year view loses its oldest part.
 * About 80 bytes per event (measured), so this caps history at roughly 0.8 MB per active user.
 */
export const HISTORY_RETENTION_MS = 400 * DAY;
/** Users are split into 7 groups by id and one group's old history is deleted each day. */
const HISTORY_BUCKETS = 7;
/** Rate-limit windows are at most 10 minutes; a day's margin is plenty. */
const RATE_LIMIT_RETENTION_MS = DAY;

/**
 * Daily housekeeping, run by the Cron Trigger (src/worker.ts). Every step deletes through an index or a small table:
 * - trash older than 30 days (partial index on deleted_at), in rounds of 500, with tombstones and new sync versions;
 * - tombstones older than 90 days (index on deleted_at), recording the newest pruned version per user;
 * - expired sessions (the sessions table has one row per signed-in device, so a scan is a few thousand rows at most);
 * - rate-limit windows older than a day (index on window_start);
 * - history older than 400 days for one seventh of the users (primary-key ranges, no table scan).
 */
export async function runMaintenance(t = now()) {
  const d = await db();
  const purged = await purgeTrash(d, t);
  const cutoff = t - TOMBSTONE_RETENTION_MS;
  const bucket = Math.floor(t / DAY) % HISTORY_BUCKETS;
  // Users in today's group: their history rows are deleted by (user_id, at) primary-key ranges.
  const group = `SELECT id FROM users WHERE unicode(substr(id, -1)) % ${HISTORY_BUCKETS} = ?2`;
  const [, tombstones, sessions, limits, events, occurrences] = await d.batch([
    d
      .prepare(
        `UPDATE sync_state SET pruned_version = MAX(pruned_version, (SELECT MAX(version) FROM task_tombstones x WHERE x.user_id = sync_state.user_id AND x.deleted_at < ?1))
         WHERE user_id IN (SELECT DISTINCT user_id FROM task_tombstones WHERE deleted_at < ?1)`,
      )
      .bind(cutoff),
    d.prepare('DELETE FROM task_tombstones WHERE deleted_at < ?').bind(cutoff),
    // Expired sessions are already rejected at sign-in checks; this only reclaims their rows.
    d.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t),
    d.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(t - RATE_LIMIT_RETENTION_MS),
    d.prepare(`DELETE FROM task_events WHERE user_id IN (${group}) AND at < ?1`).bind(t - HISTORY_RETENTION_MS, bucket),
    d.prepare(`DELETE FROM task_occurrences WHERE user_id IN (${group}) AND completed_at < ?1`).bind(t - HISTORY_RETENTION_MS, bucket),
  ]);
  const result = {
    purged,
    tombstones: tombstones?.meta?.changes ?? 0,
    expiredSessions: sessions?.meta?.changes ?? 0,
    rateLimitRows: limits?.meta?.changes ?? 0,
    oldEvents: events?.meta?.changes ?? 0,
    oldOccurrences: occurrences?.meta?.changes ?? 0,
  };
  console.log('maintenance', JSON.stringify(result));
  return result;
}
