import { db, now } from './db';

/** Limits that keep one account from filling the database. */
export const DATA_LIMITS = {
  maxTasks: 10_000,
  maxTaskBytes: 64 * 1024,
  maxStateBytes: 512 * 1024,
  maxChangesPerRequest: 500,
} as const;

export interface StoredData {
  /** False until the user's workspace has been saved for the first time. */
  exists: boolean;
  state: Record<string, unknown> | null;
  tasks: Record<string, unknown>[];
}

export async function loadUserData(userId: string): Promise<StoredData> {
  const d = await db();
  const [stateRow, taskRows] = await Promise.all([
    d.prepare('SELECT data FROM user_state WHERE user_id = ?').bind(userId).first<{ data: string }>(),
    d.prepare('SELECT data FROM user_tasks WHERE user_id = ?').bind(userId).all<{ data: string }>(),
  ]);
  return {
    exists: !!stateRow,
    state: stateRow ? (JSON.parse(stateRow.data) as Record<string, unknown>) : null,
    tasks: taskRows.results.map((r) => JSON.parse(r.data) as Record<string, unknown>),
  };
}

export interface ChangeSet {
  state?: unknown;
  upserts?: unknown;
  deletes?: unknown;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Check a change set from the client. Returns an error message, or the cleaned-up changes. */
export function validateChanges(body: ChangeSet | null):
  | string
  | {
      state: string | null;
      upserts: { id: string; json: string }[];
      deletes: string[];
    } {
  if (!body || typeof body !== 'object') return 'Send a JSON body.';
  const upsertsIn = body.upserts ?? [];
  const deletesIn = body.deletes ?? [];
  if (!Array.isArray(upsertsIn) || !Array.isArray(deletesIn)) return 'upserts and deletes must be arrays.';
  if (upsertsIn.length + deletesIn.length > DATA_LIMITS.maxChangesPerRequest) return `Send at most ${DATA_LIMITS.maxChangesPerRequest} changes per request.`;
  let state: string | null = null;
  if (body.state !== undefined) {
    if (!body.state || typeof body.state !== 'object' || Array.isArray(body.state)) return 'state must be an object.';
    state = JSON.stringify(body.state);
    if (state.length > DATA_LIMITS.maxStateBytes) return 'Workspace data is too large.';
  }
  const upserts: { id: string; json: string }[] = [];
  for (const t of upsertsIn) {
    const id = (t as { id?: unknown })?.id;
    if (!t || typeof t !== 'object' || typeof id !== 'string' || !ID.test(id)) return 'Each task needs a valid id.';
    const json = JSON.stringify(t);
    if (json.length > DATA_LIMITS.maxTaskBytes) return 'A task is too large. Shorten its description or subtasks.';
    upserts.push({ id, json });
  }
  const deletes: string[] = [];
  for (const id of deletesIn) {
    if (typeof id !== 'string' || !ID.test(id)) return 'Invalid task id in deletes.';
    deletes.push(id);
  }
  return { state, upserts, deletes };
}

/** Apply validated changes. Last write wins per task. */
export async function saveChanges(
  userId: string,
  changes: {
    state: string | null;
    upserts: { id: string; json: string }[];
    deletes: string[];
  },
): Promise<string | null> {
  const d = await db();
  const t = now();
  if (changes.upserts.length) {
    const count = await d.prepare('SELECT COUNT(*) AS n FROM user_tasks WHERE user_id = ?').bind(userId).first<{ n: number }>();
    if ((count?.n ?? 0) + changes.upserts.length - changes.deletes.length > DATA_LIMITS.maxTasks) {
      // Only new tasks count towards the limit; check precisely before refusing.
      const ids = changes.upserts.map((u) => u.id);
      let existing = 0;
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90);
        const r = await d
          .prepare(`SELECT COUNT(*) AS n FROM user_tasks WHERE user_id = ? AND id IN (${chunk.map(() => '?').join(',')})`)
          .bind(userId, ...chunk)
          .first<{ n: number }>();
        existing += r?.n ?? 0;
      }
      if ((count?.n ?? 0) + ids.length - existing - changes.deletes.length > DATA_LIMITS.maxTasks)
        return `You’ve reached the limit of ${DATA_LIMITS.maxTasks.toLocaleString('en')} tasks. Permanently delete some from Trash first.`;
    }
  }
  const statements: D1PreparedStatement[] = [];
  if (changes.state !== null) {
    statements.push(
      d
        .prepare('INSERT INTO user_state (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
        .bind(userId, changes.state, t),
    );
  }
  for (const u of changes.upserts) {
    statements.push(
      d
        .prepare(
          'INSERT INTO user_tasks (user_id, id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
        )
        .bind(userId, u.id, u.json, t),
    );
  }
  for (const id of changes.deletes) statements.push(d.prepare('DELETE FROM user_tasks WHERE user_id = ? AND id = ?').bind(userId, id));
  for (let i = 0; i < statements.length; i += 100) await d.batch(statements.slice(i, i + 100));
  return null;
}
