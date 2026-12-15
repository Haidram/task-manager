-- Incremental sync, deletion propagation and a cheap task counter. Idempotent like every migration here.

-- One row per user. `version` goes up by one in every save that changes something, in the same transaction, and
-- each changed task row gets that version in tasks.synced_at. A client that has seen version V only needs rows with
-- synced_at > V, and nothing at all when version = V (one row read).
-- task_count is maintained by saves and the trash purge, so the 10,000-task limit check doesn't count every row.
-- pruned_version: tombstones up to this version have been deleted, so older cursors must do a full sync.
CREATE TABLE IF NOT EXISTS sync_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 0,
  task_count INTEGER NOT NULL DEFAULT 0,
  pruned_version INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- Existing workspaces start at their newest synced_at (server ms before this migration), so every later version is
-- larger than any value already stored. INSERT OR IGNORE keeps re-runs harmless.
INSERT OR IGNORE INTO sync_state (user_id, version, task_count, pruned_version)
  SELECT user_id, MAX(synced_at), COUNT(*), 0 FROM tasks GROUP BY user_id;
INSERT OR IGNORE INTO sync_state (user_id, version, task_count, pruned_version)
  SELECT user_id, 0, 0, 0 FROM user_preferences;

-- Permanently deleted tasks, so other devices remove them too. Kept 90 days (see maintenance.ts).
CREATE TABLE IF NOT EXISTS task_tombstones (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS task_tombstones_version ON task_tombstones(user_id, version);
CREATE INDEX IF NOT EXISTS task_tombstones_deleted ON task_tombstones(deleted_at);
