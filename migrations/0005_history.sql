-- Task history, recurring-task occurrences, and the index the trash purge uses.
-- Idempotent like every migration here (see IMPLEMENTATION.md). Timestamps are UTC epoch milliseconds.

-- Meaningful task changes, one small row each (no snapshots). Written by the server while saving, by diffing
-- the stored row against the incoming task. The primary key doubles as the (user, time) index analytics need.
-- from_value / to_value are untyped: statuses and dates as text, timestamps as integers.
CREATE TABLE IF NOT EXISTS task_events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'created', 'completed', 'reopened', 'status', 'rescheduled', 'start_moved', 'planned', 'priority',
    'trashed', 'restored', 'purged', 'logged', 'unlogged'
  )),
  from_value,
  to_value,
  PRIMARY KEY (user_id, at, task_id, type)
) WITHOUT ROWID;

-- One row per completed occurrence of a repeating task. series_id is the first task of a recurring series
-- (later instances carry it as `seriesId`), or the task itself for perpetual tasks.
-- occurrence_at is the instance's due time (recurring) or the completion time (perpetual log entries).
CREATE TABLE IF NOT EXISTS task_occurrences (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  series_id TEXT NOT NULL,
  occurrence_at INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  due_at INTEGER,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, series_id, occurrence_at)
) WITHOUT ROWID;

-- Only trashed tasks are indexed, so ordinary task writes pay nothing for it.
CREATE INDEX IF NOT EXISTS tasks_trashed ON tasks(deleted_at) WHERE deleted_at IS NOT NULL;
