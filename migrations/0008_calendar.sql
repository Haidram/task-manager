-- Settings only. External calendar events are never persisted in D1.
CREATE TABLE IF NOT EXISTS integration_settings (
  account_id TEXT PRIMARY KEY REFERENCES mail_accounts(id) ON DELETE CASCADE,
  email_enabled INTEGER NOT NULL DEFAULT 1 CHECK(email_enabled IN (0, 1)),
  calendar_enabled INTEGER NOT NULL DEFAULT 0 CHECK(calendar_enabled IN (0, 1)),
  calendar_authorized INTEGER NOT NULL DEFAULT 0 CHECK(calendar_authorized IN (0, 1))
);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_calendar_source ON tasks(user_id, source) WHERE source LIKE 'calendar:%';
