-- Normalised storage for workspace data that previously lived in user_tasks / user_state JSON.
-- Every statement must stay idempotent: the app also applies pending migrations at runtime (src/server/db.ts).
-- Tables keyed by (user_id, …) are WITHOUT ROWID: no separate primary-key index, so each row write costs one write.
-- Timestamps are UTC epoch milliseconds.

-- Display and notification preferences (was `settings` inside user_state).
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('system', 'light', 'dark')),
  week_start INTEGER NOT NULL DEFAULT 1 CHECK (week_start IN (0, 1)),
  default_reminder_min INTEGER NOT NULL DEFAULT 30 CHECK (default_reminder_min BETWEEN 0 AND 525600),
  daily_capacity_min INTEGER NOT NULL DEFAULT 360 CHECK (daily_capacity_min BETWEEN 0 AND 1440),
  notify_reminders INTEGER NOT NULL DEFAULT 1 CHECK (notify_reminders IN (0, 1)),
  notify_overdue INTEGER NOT NULL DEFAULT 1 CHECK (notify_overdue IN (0, 1)),
  notify_unblocked INTEGER NOT NULL DEFAULT 1 CHECK (notify_unblocked IN (0, 1)),
  notify_browser INTEGER NOT NULL DEFAULT 0 CHECK (notify_browser IN (0, 1)),
  sidebar_collapsed INTEGER NOT NULL DEFAULT 0 CHECK (sidebar_collapsed IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Task categories (was `categories` inside user_state).
CREATE TABLE IF NOT EXISTS categories (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
  name TEXT NOT NULL CHECK (length(name) <= 200),
  color TEXT NOT NULL DEFAULT 'gray' CHECK (color IN ('blue', 'violet', 'teal', 'pink', 'amber', 'gray')),
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) WITHOUT ROWID;

-- Tasks (was one JSON blob per task in user_tasks).
-- category_id is a soft reference: the client may briefly hold ids of categories deleted in another request.
CREATE TABLE IF NOT EXISTS tasks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
  seq INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  type TEXT NOT NULL DEFAULT 'one_time' CHECK (type IN ('one_time', 'perpetual')),
  category_id TEXT,
  assignee_id TEXT NOT NULL DEFAULT 'me',
  creator_id TEXT NOT NULL DEFAULT 'me',
  start_at INTEGER,
  due_at INTEGER,
  all_day INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
  reminder_minutes INTEGER,
  recurrence_freq TEXT CHECK (recurrence_freq IS NULL OR recurrence_freq IN ('daily', 'weekly', 'monthly', 'yearly')),
  recurrence_interval INTEGER CHECK (recurrence_interval IS NULL OR recurrence_interval >= 1),
  recurrence_weekdays TEXT CHECK (recurrence_weekdays IS NULL OR json_valid(recurrence_weekdays)),
  planned_for TEXT CHECK (planned_for IS NULL OR planned_for GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  estimate_min INTEGER,
  position REAL NOT NULL DEFAULT 0,
  completions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(completions)),
  source TEXT,
  -- Any task fields this schema doesn't know yet, as JSON, so nothing the client sends is lost.
  extra TEXT CHECK (extra IS NULL OR json_valid(extra)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  deleted_at INTEGER,
  -- Server time of the last write (for future incremental sync).
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) WITHOUT ROWID;

-- Checklist items. The composite foreign key keeps them inside their owner's task.
CREATE TABLE IF NOT EXISTS subtasks (
  user_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  id TEXT NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
  title TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  completed_at INTEGER,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, task_id, id),
  FOREIGN KEY (user_id, task_id) REFERENCES tasks(user_id, id) ON DELETE CASCADE
) WITHOUT ROWID;

-- "task_id is blocked by depends_on_id". depends_on_id is a soft reference (it may point at a purged task).
CREATE TABLE IF NOT EXISTS task_dependencies (
  user_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  depends_on_id TEXT NOT NULL CHECK (length(depends_on_id) BETWEEN 1 AND 64 AND depends_on_id <> task_id),
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, task_id, depends_on_id),
  FOREIGN KEY (user_id, task_id) REFERENCES tasks(user_id, id) ON DELETE CASCADE
) WITHOUT ROWID;
