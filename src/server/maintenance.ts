import { db, now } from './db';
import { purgeTrash } from './history';

/** Daily housekeeping, run by the Cron Trigger (src/worker.ts). A handful of queries in total. */
export async function runMaintenance(t = now()) {
  const d = await db();
  const purged = await purgeTrash(d, t);
  // Expired sessions are already rejected at sign-in checks; this only reclaims their rows.
  const sessions = await d.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t).run();
  const result = { purged, expiredSessions: sessions.meta?.changes ?? 0 };
  console.log('maintenance', JSON.stringify(result));
  return result;
}
