-- Indexes for Home and Insights aggregates (src/server/analytics.ts). Idempotent like every migration here.
-- Each turns a per-user scan of all tasks into a range scan over the requested period.
-- Write cost: one index row per task insert, plus one when the indexed column changes (completion, reschedule).
-- The completed/due indexes are partial, so tasks without a completion or deadline are not indexed at all.

CREATE INDEX IF NOT EXISTS tasks_user_created ON tasks(user_id, created_at);
CREATE INDEX IF NOT EXISTS tasks_user_completed ON tasks(user_id, completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_user_due ON tasks(user_id, due_at) WHERE due_at IS NOT NULL;
