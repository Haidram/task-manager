# Implementation record

Keep this file current at the end of each phase.

## Architecture

- **Runtime:** Astro 7 + Preact on Cloudflare Workers (`@astrojs/cloudflare`). Config: `cloudflare.config.ts`.
  The entrypoint `src/worker.ts` is the adapter's `fetch` handler plus a `scheduled()` handler for the daily Cron Trigger.
- **Database:** one D1 database (`task-manager`, binding `DB`). All timestamps are UTC epoch milliseconds.
- **Secrets:** Workers Secrets declared in `cloudflare.config.ts` (OAuth clients, `ENCRYPTION_KEY`, `ALLOWED_EMAILS`); `.dev.vars` locally.
- **Auth:** Google / Microsoft OAuth (arctic, PKCE). Sessions store only a SHA-256 hash of the cookie token, 30-day sliding expiry.
- **Data flow:** the client keeps a `localStorage` copy for instant load and offline use, and syncs diffs to `/api/data`
  (`src/app/lib/store.ts`). The API contract (`{ state, upserts: Task[], deletes }`) is unchanged; the server maps it to tables
  and derives history by comparing each incoming task with the stored row.
- **Isolation:** every workspace table has `user_id` in its primary key; every query filters by the session user's id.
  Subtasks and dependencies use a composite foreign key `(user_id, task_id) → tasks(user_id, id)`. Deleting a user
  removes all of their rows.

## Migrations

`migrations/*.sql`, versioned and idempotent (`CREATE … IF NOT EXISTS`, no drops). Applied two ways, sharing the
`d1_migrations` bookkeeping table:

- automatically on the first DB access per isolate (`src/server/db.ts`; one batched read when nothing is pending);
- manually with `npx cf d1 migrations apply <database-id> [--local]`.

Rule: every new migration must be safe to run twice and must not drop or rewrite existing data.

## Schema

| Table | Purpose | Since |
| --- | --- | --- |
| `users`, `oauth_identities`, `sessions` | accounts, linked Google/Microsoft logins, hashed sessions | 0001 |
| `mail_accounts`, `inbox_items` | Gmail/Outlook connections (encrypted tokens) and imported messages. Unchanged | 0001 |
| `rate_limits` | fixed-window counters | 0002 |
| `user_state` | JSON of the workspace remainder: members, **notifications**, profile title, `seq`, reminder bookkeeping (`sentReminders`, `sentOverdue`) | 0003 |
| `user_tasks` | **legacy**, one JSON blob per task. Read once per user for migration, no longer written | 0003 |
| `user_preferences` | theme, week start, default reminder, **daily capacity**, notification toggles, sidebar | 0004 |
| `categories` | name, color, position | 0004 |
| `tasks` | every task field as a column. Calendar scheduling = `start_at`/`due_at`/`all_day`; daily planning = `planned_for`; **Kanban order** = `position` within a status; **trash** = `deleted_at`; recurrence = `recurrence_*`; perpetual log = `completions`; unknown fields (incl. `seriesId`) in `extra` | 0004 |
| `subtasks` | checklist items, ordered | 0004 |
| `task_dependencies` | `task_id` blocked by `depends_on_id`, ordered | 0004 |
| `task_events` | **history**: one row per meaningful change, `(user_id, at, task_id, type)` + `from_value`/`to_value` | 0005 |
| `task_occurrences` | one row per completed occurrence of a repeating task, keyed by series + occurrence time | 0005 |
| index `tasks_trashed` | partial index on `deleted_at` (trashed tasks only) for the purge job | 0005 |

`category_id` and `depends_on_id` are soft references (no FK): the client can briefly reference a category or task
deleted in an earlier request, and a hard FK would make the whole save fail.

## History, undo, recurrence, trash

- **Events** (`src/server/history.ts`):
  - Types: `created`, `completed`, `reopened`, `status` (Kanban column move), `rescheduled` (due), `start_moved`
    (start only), `planned`, `priority`, `trashed`, `restored`, `purged`, `logged`/`unlogged` (perpetual).
  - Each is computed by comparing the stored row with the incoming one.
  - Not recorded: title/description edits, reorders within a column, a workspace's first upload, and the automatic
    due-date advance after a perpetual log.
- **Undo:** the client undoes by restoring a snapshot, which syncs as the reverse change. An event that exactly
  reverses one recorded for the same task in the last 5 minutes deletes it instead of being stored. Undone actions
  leave no history, and the undo stack itself stays client-side.
- **Occurrences:**
  - Completing a recurring task records `(series, due time)`; the client tags the instances it spawns with `seriesId`.
    Older spawned instances have no link.
  - Each perpetual log entry records `(task, completion time)`.
  - Reopening or undoing removes the occurrence.
- **Trash:** the Cron Trigger (`17 3 * * *` UTC → `src/server/maintenance.ts`) permanently deletes tasks trashed
  more than 30 days ago.
  - The deletion includes their subtasks and dependencies in both directions, plus a `purged` event, in batches of 500.
  - The same job deletes expired session rows.
  - The client also hides more than 30 days of trash on load, as before.
- **Reminders/notifications:** still generated by the client and stored in `user_state` (one row write per change,
  cheaper than per-notification rows). On load, the server drops reminder bookkeeping for tasks that no longer exist.
- **API:** `GET /api/history?since&until&task&limit` returns the user's events and occurrences, newest first,
  with at most 400 days and 5000 rows per request.

## Free-tier choices

- New tables are `WITHOUT ROWID`, so each row write is one write.
  - `task_events`' primary key starts `(user_id, at)` and also serves as the time-range index.
  - The only secondary index is partial (trashed tasks only).
- Writes bind rows as a JSON array and expand them with `json_each()`.
  - A save, including history, is a fixed set of statements in **one** batch: one query against the per-invocation
    limit, and one transaction.
  - JSON parameters stay under 1 MB.
- Upserts carry `WHERE <any column changed>`, so unchanged rows cost zero writes.
- One read of the touched tasks serves both the history comparison and the task-limit check.
- The cron job runs at most 10 rounds of one read and one batch each.

## Completed

- Phase 1: OAuth sign-in, sessions, Gmail/Outlook import, rate limits, account deletion, JSON task sync.
- Phase 2:
  - Normalised tables for tasks, subtasks, dependencies, categories and preferences, plus versioned migrations.
  - Legacy JSON migration and isolation tests.
- Phase 3:
  - History (`task_events`) with undo cancellation, and recurring/perpetual occurrences (`task_occurrences`).
  - Cron Trigger for the 30-day trash purge and session cleanup.
  - `/api/history`, `seriesId` on spawned recurring instances, and pruning of reminder bookkeeping.
  - Tests: `tests/unit/history.test.ts`.

## Pending (later phases)

- **Time blocks:** the UI has no separate time-block entity (a task's start/due is its block on the calendar). Add a
  table only when the UI gets one.
- **Daily plans:** derived from `tasks.planned_for`, `planned` events and `user_preferences.daily_capacity_min`.
  A `daily_plans` table only if per-day notes or commitments are added.
- **Server-side reminder delivery** (email/push) needs a delivery channel. The cron would then scan reminder times,
  which needs an index.
- Analytics UI on top of `/api/history`. Consider event retention if storage ever matters.
- Incremental sync via `tasks.synced_at` (needs an index on `tasks(user_id, synced_at)`). Today each refresh reads
  all of a user's rows.
- Move notifications/members out of `user_state` if they need querying.
- Drop `user_tasks` after production data has been verified (destructive; needs sign-off).
- Production: apply migrations `0004`–`0005` (or let the runtime runner do it); the cron trigger deploys with the Worker.

## Key files

- `migrations/0001_init.sql` … `0005_history.sql`
- `cloudflare.config.ts` (entrypoint, cron), `src/worker.ts`
- `src/server/db.ts`: connection plus migration runner
- `src/server/userdata.ts`: validation, row mapping, load/save (+ history), legacy migration
- `src/server/history.ts`: event and occurrence derivation, undo cancellation, trash purge, history queries
- `src/server/maintenance.ts`: daily cron job
- `src/server/auth.ts`: sessions, users, account deletion
- `src/pages/api/data.ts`, `src/pages/api/history.ts`
- `src/app/lib/store.ts`: client sync and actions (only change: `seriesId` on spawned recurring instances)
- `tests/unit/storage.test.ts`, `tests/unit/history.test.ts`, `tests/unit/stubs/d1.ts`
