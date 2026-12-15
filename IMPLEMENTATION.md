# Implementation record

Keep this file current at the end of each phase.

## Architecture

- **Runtime:** Astro 7 + Preact on Cloudflare Workers (`@astrojs/cloudflare`). Config: `cloudflare.config.ts`.
  The entrypoint `src/worker.ts` is the adapter's `fetch` handler plus a `scheduled()` handler for the daily Cron Trigger.
- **Database:** one D1 database (`task-manager`, binding `DB`). All timestamps are UTC epoch milliseconds.
- **Secrets:** Workers Secrets declared in `cloudflare.config.ts` (OAuth clients, `ENCRYPTION_KEY`, `ALLOWED_EMAILS`); `.dev.vars` locally.
- **Auth:** Google / Microsoft OAuth (arctic, PKCE). Sessions store only a SHA-256 hash of the cookie token, 30-day sliding expiry.
- **Data flow:** the browser keeps the workspace in IndexedDB and syncs differences with `/api/data`
  (*Sync* below). The task JSON shape is unchanged; the server maps it to tables and derives history by comparing each
  incoming task with the stored row.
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
| `sync_state` | per user: sync `version` (bumped by every changing save), `task_count` (limit check), `pruned_version` | 0007 |
| `task_tombstones` | ids of permanently deleted tasks (90 days) so other devices drop them; indexed by `(user_id, version)` and `deleted_at` | 0007 |
| indexes `tasks_user_created`, `tasks_user_completed`, `tasks_user_due` | `(user_id, time)` range indexes for analytics; the last two are partial (non-null only) | 0006 |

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
  with at most 400 days and 5000 rows per request (page by passing the oldest `at` as the next `until`).
- **Undo cancellation** is matched in JavaScript against one read of the last 5 minutes of events, not by a
  correlated subquery per new event.
- **Retention:** history and occurrences older than 400 days are deleted by the daily job, one seventh of the users
  per day, by primary-key range.

## Sync (phase 5)

- **Versions:**
  - Every save that changes something increments `sync_state.version` in its own transaction (`RETURNING`).
  - Every changed task row gets that value in `tasks.synced_at`.
  - Versions are per-user counters, so there are no clock races. Existing users were seeded with their newest
    `synced_at`.
- **Pull:** `GET /api/data?since=V`:
  - When the version is still `V`, the answer is `unchanged`. That costs one row read, plus two for the session.
  - Otherwise the server returns the workspace settings, the rows with `synced_at > V` (a scan of that user's
    tasks), the children of the changed tasks, and tombstones with `version > V`.
  - A cursor older than `pruned_version` gets `reset`, and the client then does a full sync.
- **Full sync:** `GET /api/data?after=<id>` pages through tasks 250 at a time in primary-key order. Children are read
  by a primary-key range. The first page carries the settings and the version to use as the cursor.
  - At most 4 D1 queries per request, well inside the Free plan's 50 per invocation.
  - A full page measured 3.9 ms of CPU to build, inside the Free plan's 10 ms.
- **Push:** `POST /api/data` takes `{ upserts, deletes, state?, bases }`, where `bases` maps each task id to the
  version its copy is based on.
  - **Identical tasks** (task row, subtasks and dependencies) are skipped. A no-op save writes nothing.
  - **Conflicts:** when the stored task changed after the client's base, the edit with the later `updatedAt` wins.
    A losing edit isn't written, and the stored copy is returned in `conflicts`; the client replaces its copy and
    tells the user.
  - **Clients without bases** (old cached JS) keep last-write-wins.
  - **Permanent deletes** leave a tombstone. Re-uploading the task (undo) clears it, so an edit wins over a delete.
  - **Index writes:** existing tasks are written with an upsert whose `SET` lists only the plain columns plus the
    indexed columns that changed. Listing an indexed column rewrites its index entry even when the value is the
    same (measured).
  - **Children:** stale subtasks and dependencies are worked out in JavaScript from the stored rows and deleted by
    key.
  - **Task limit:** checked against `sync_state.task_count`. An exact count runs only when the counter says the limit
    would be passed, and it repairs the counter.
  - **Response:** `{ version, bumped, conflicts }`. When `bumped` and the client's cursor is `version - 1`, the
    cursor moves forward, so the device doesn't download its own edits again.
- **Client** (`src/app/lib/store.ts`, `idb.ts`, `outbox.ts`):
  - **Local copy:** one IndexedDB record per user holds the state, cursor, bases, pending task ids and the
    pending-settings flag. It's written on every change.
  - **Unload:** a synchronous localStorage journal is written only when the page unloads during an IndexedDB write.
  - **Boot:** reads the last user's record and renders at once, then syncs, so one request per page load. There's no
    `/api/me` call; the data response includes the user.
  - **Merging:** pending local edits are kept over server data until they upload.
  - **Tabs:** they share state through BroadcastChannel plus the IndexedDB record. Uploads run under a Web Lock.
  - **Pull triggers:** page load, the tab becoming visible (at most every 30 s), and the `online` event.
  - **Leaving the page:** a small keepalive upload.
  - **Migration:** the old localStorage copy is migrated once, keeping offline edits, then removed.
  - **Sign-out** deletes the local copy once everything is saved. Account deletion deletes it at once. The sign-in
    page forgets the last user, so another account's copy is never shown.
- **Insights cache:** `/api/analytics` returns the version it was computed at. The client caches figures per range in
  sessionStorage and refetches only when a newer version has been seen, or on a new day or time zone.
- **Home** computes momentum and streak locally (`localMomentum`, from the synced copy), so Home makes no analytics
  request.
- **Rate limiting** for saves (`softRateLimit`) counts in isolate memory. It uses the D1 counter (one write) only
  after a tenth of the limit is used in that isolate. Other limits are unchanged.

## Home and Insights analytics

- **API:** `GET /api/analytics?days=1..365&tz=<IANA zone>` (`src/server/analytics.ts`). It runs one batch of 6 grouped
  queries over the current period and the previous period of the same length, and returns compact JSON: a daily
  series, a current and previous summary, category and priority breakdowns, weekdays, best days, streaks, recurring
  series and the trend.
- **Sources:** no analytics tables.
  - `tasks` gives created, final completion (`status = 'done'` + `completed_at`), deadlines, category and priority.
  - `task_events` gives reschedules, postponements and reopens.
  - `task_occurrences` gives recurring and perpetual completions.
  - Trashed tasks are excluded.
- **Reopened tasks:** a reopened task isn't `done`, so it doesn't count; completing it again counts once, on the new
  day. Reopens are reported separately.
- **Time zones:** the server builds the UTC offsets in force over the range, including DST changes, from the
  browser's IANA zone, and buckets in SQL with `(ms + CASE offset) / DAY`. The tests check SQL against JavaScript
  for UTC, India, New York and Lord Howe.
- **Index use:** every query is a `(user_id, time)` range scan. A test asserts the query plan never scans `tasks`.
  `task_occurrences` is read by user prefix, which is small.
- **Definitions:**
  - Completion rate = share of tasks whose deadline passed in the period that are done.
  - Adherence = share of those done by the deadline. All-day deadlines last until the end of the local day.
  - On-time rate = share of completed tasks with deadlines that were done in time.
  - Avg completion time = time from created to completed.
  - Consistency = recurring instances due in the period that were completed on schedule.
  - Streak = consecutive local days with any completion. Today doesn't break it, and the window is 365 days.
  - Trend = least-squares slope of daily completions.
- **Client:**
  - `src/app/lib/analytics.ts` (`useAnalytics`) caches results per range in sessionStorage, keyed by the sync
    version they were computed at. It refetches only after a newer version is seen (1.5 s debounce).
  - Pure helpers live in `src/app/lib/periods.ts`.
  - Home's live widgets (today's overview, overdue/upcoming, progress, workload versus `daily_capacity_min`, the
    7-day load) come from `todayOverview()` over the D1-synced store, so they update instantly. Since phase 5,
    streak and weekly momentum come from `localMomentum()` too, so Home makes no analytics request. Insights still uses
    the server aggregates.
- **Known limits:**
  - A recurring task left undone for several periods counts as one missed instance, because only one instance exists.
  - Tasks created in a workspace's first upload have `created_at`, but no `created` event. Analytics use the column.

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
- The cron job runs at most 10 rounds of one read and one batch each, plus one batch.
  - Purge counters are computed in JavaScript and applied with `UPDATE … FROM`.
  - Dependency cleanup is limited to the affected users.
  - Rate-limit windows older than a day are deleted through their index.

## Capacity and cost (measured December 2026)

**Measured** with `npm run measure` (`tests/measure/usage.test.ts`). It runs on a real local D1 (workerd via
Miniflare) and reads D1's own `rows_read`/`rows_written` counters. Results are in `tests/measure/results-*.json`.

*Before* is the code at the start of phase 5. Workspaces are synthetic: 300 tasks with about 1.5 subtasks each.

| Operation (300-task workspace) | Before: reads / writes | After: reads / writes |
| --- | --- | --- |
| Page load, nothing changed elsewhere | 1,270 / 0, plus `/api/me` | **1 / 0** (+2 for the session) |
| Page load after one change on another device | 1,270 / 0 | 323 / 0 |
| First load on a new device | 1,270 / 0 | 799 / 0 (2 pages) |
| Complete a task | 24 / 5, +1 rate-limit write | 20 / **4** |
| Create a task | 321 / 5, +1 | **20** / 6 |
| Toggle a subtask | — | 25 / 4 |
| Re-save an unchanged task | — | 12 / 0 |
| Reschedule 20 tasks (bulk) | 953 / 86 | 334 / 59 |
| Insights, 30 days | 1,224 / 0 | 1,219 / 0 (cached until the next change) |
| Home momentum and streak | 664 per refresh (analytics) | 0 (local) |
| Daily cron, nothing to purge | 2 | 244 |
| Daily cron, purging 100 tasks | — | 1,644 / 550 (6,557 before the purge fix) |

**Other measurements:**

- **Session check:** 2 reads per API request.
- **Migration check per new Worker isolate:** 7 reads.
- **Storage:** about 125 KB per 300-task workspace; each history event is about 80 bytes.
- **CPU:** building a full 250-task page takes 3.9 ms of Node CPU.
- **Inbox badge** (unchanged integration): 153 reads per page load for a mailbox with 100 imported messages.
- **2,000-task workspace:** full sync 5,238 reads over 8 pages. Before, it was 8,410 reads in one 1.2 MB response.

**Assumptions for the estimates (not measured):**

- **Activity:** 40% of registered users are active on a given day, with a median of 150 tasks.
- **Per active user per day:**
  - 20 page loads and 20 saves, plus 1 bulk edit.
  - 10 tab-focus checks and 2 Insights views.
  - A new-device full sync once a month.
- **Multiple devices:** 30% of users use two devices and switch 4 times a day.
- **Mailboxes:** 25% of users have one, with 100 items and 2 syncs a day.
- **History:** 25 events a day.
- **CPU:** 2 ms per request.
- **Cron:** about 7% of users purge one task a month.

Together this comes to about 3,200 reads, 140 writes (plus about 25 history deletions in steady state), 75 Worker
requests and 150 ms of CPU per active user per day. Static pages and assets are free and aren't counted.

**Daily load and share of the Free plan:**

| Registered users | Reads/day | Writes/day | Worker requests/day | DB size (steady state) |
| --- | --- | --- | --- | --- |
| 100 | 127k (2.5%) | 6.7k (7%) | 3.0k (3%) | ~38 MB (8%) |
| 1,000 | 1.27M (25%) | 67k (**67%**) | 30k (30%) | ~380 MB (**76%** of 500 MB) |
| 5,000 | 6.4M (127%) | 336k (336%) | 149k (149%) | ~1.9 GB |
| 10,000 | 12.7M | 673k | 298k | ~3.8 GB |

**Estimated monthly cost** (official pricing as of December 2026: Workers Paid $5/month with 10M requests and 30M CPU ms
included; D1 with 25B reads, 50M writes and 5 GB included):

| Users | Plan | Estimate |
| --- | --- | --- |
| 100 | Free | **$0** |
| 1,000 | Free | **$0**. Writes are the tightest at 67%, then DB size at 76% once history fills 400 days. |
| 5,000 | Paid | **$5.00**: 10M writes, 191M reads, 4.5M requests, 9M CPU ms and 1.9 GB, all within what's included |
| 10,000 | Paid | **$5.00**: 20M writes, 382M reads, 8.9M requests, 18M CPU ms and 3.8 GB, all within what's included. Requests pass 10M at about 11k users (+$0.30 per million). |

Under the same assumptions, the code before this phase would have read about 6M rows/day at 1,000 users. That's over
the Free plan's 5M, and failing queries would have started there.

**Sensitivity:**

- **Writes** scale with edits. If 60% of users are active, or the average user saves 30 times a day, 1,000 users
  exceed 100k writes/day.
- **Reads** scale with Insights views and cross-device switches. Each scales with workspace size.
- **When to upgrade:** above about 1,000 registered users, or once writes pass 70k/day or the database passes 400 MB.

## Integration review (Gmail / Outlook): recommendations only, nothing changed

1. **Inbox badge on every page load.** The Shell calls `GET /api/inbox?status=new`, which returns up to 200 items
   plus a `GROUP BY status` count over all of the user's items. That measured 153 reads per page load for 100 items,
   the largest per-navigation cost left. Suggest a counts-only request, `?counts=1`, which can be served from the
   `inbox_user_status` index, plus caching the badge in sessionStorage for a few minutes.
2. **Free-plan subrequest limit.** `fetchGmail` makes 1 list call plus up to 25 metadata calls per mailbox, and
   `POST /api/inbox/sync` syncs all of a user's mailboxes in one request. On the Free plan, with its 50 subrequests
   per invocation, two Gmail mailboxes with many new messages can exceed that and fail. Suggest Gmail's batch
   endpoint, or syncing one mailbox per request.
3. **Known-id lookup reads every imported item.** `syncAccount` runs
   `SELECT external_id FROM inbox_items WHERE account_id = ?`, which reads every item ever imported for the mailbox.
   Suggest checking only the fetched ids (`external_id IN (json_each(?))`, at most 25 reads), or pruning archived and
   converted items after N days. `inbox_items` currently grows forever.
4. **Inbox page opens.** Opening the Inbox page always triggers a sync request. The server skips mailboxes synced in
   the last 2 minutes, but each call still costs a session check, a `mail_accounts` read and a rate-limit write.
   Suggest skipping the request client-side within the same 2-minute window.
5. **`inbox_items` uses a TEXT `PRIMARY KEY` (a rowid table) plus two secondary indexes.** Each imported message is
   about 4 rows written. A `WITHOUT ROWID` table keyed by `(user_id, account_id, external_id)` would halve that, but
   needs a table rebuild migration.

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
- Phase 5 (production and cost):
  - **Sync:** IndexedDB offline copy, outbox with conflict resolution, incremental and paged sync, tombstones,
    versioned cursors, multi-tab locking, and one request per page load.
  - **Write and read cuts:**
    - Index writes only for changed indexed columns.
    - Unchanged tasks are skipped.
    - Children are deleted by key.
    - The task counter replaces `COUNT(*)`.
    - Undo matching happens in JavaScript.
    - Saves are rate-limited in memory.
    - The trash purge was fixed.
    - Rate limits are cleaned up.
    - History is kept 400 days.
  - **Account deletion** covers the new tables and rate-limit keys; a test checks every table with a `user_id` column.
  - **Privacy policy** updated for history, sync records, the IndexedDB copy, retention and backups.
  - **Measurement harness:** `npm run measure`. Deployment guide: `DEPLOYMENT.md`.
  - **Tests:** `sync.test.ts` and `outbox.test.ts`, a local momentum test, and browser tests for offline queueing
    and cross-device sync.
- Phase 4:
  - Home and Insights connected to D1 aggregates (`/api/analytics`), plus migration `0006` indexes.
  - Time-zone and DST-correct day bucketing, and comparison with the previous period.
  - Tests:
    - `tests/unit/analytics.test.ts` covers SQL aggregates, time zones, reopen handling, isolation and query plans.
    - `logic.test.ts` covers today's overview and period bucketing.
    - The browser test covers Home and Insights.

## Pending (later phases)

- **Time blocks:** the UI has no separate time-block entity (a task's start/due is its block on the calendar). Add a
  table only when the UI gets one.
- **Daily plans:** derived from `tasks.planned_for`, `planned` events and `user_preferences.daily_capacity_min`.
  A `daily_plans` table only if per-day notes or commitments are added.
- **Server-side reminder delivery** (email/push) needs a delivery channel. The cron would then scan reminder times,
  which needs an index.
- Consider event retention if storage ever matters. Calendar still reads the synced store directly; it could show
  daily load against capacity using `todayOverview`'s logic.
- **Changed-rows scan:** an incremental pull after another device's change scans the user's task rows (N reads).
  An index on `tasks(user_id, synced_at)` would make it proportional to the changes, at +1 write per task write.
  Revisit if multi-device use is heavy.
- **Settings conflicts:** conflict resolution is per task, by `updatedAt`. Workspace settings, categories and
  notifications are still last-write-wins as a whole.
- **Index cost of soft-deletes:** `deleted_at` changes (trash and restore) write the `tasks_trashed` index.
- **First run offline:** the first time this release runs on a device while offline, there's no IndexedDB copy and
  no known user. The app then shows "can't connect" instead of the old localStorage copy, which is migrated on the
  first online load.
- Move notifications/members out of `user_state` if they need querying.
- Drop `user_tasks` after production data has been verified (destructive; needs sign-off).
- Production: apply migrations `0004`–`0007` (see DEPLOYMENT.md for the write cost on the Free plan); the cron trigger deploys with the Worker.

## Key files

- `migrations/0001_init.sql` … `0007_sync.sql`
- `cloudflare.config.ts` (entrypoint, cron), `src/worker.ts`
- `src/server/db.ts`: connection plus migration runner
- `src/server/userdata.ts`: validation, row mapping, load/save (+ history), legacy migration
- `src/server/history.ts`: event and occurrence derivation, undo cancellation, trash purge, history queries
- `src/server/maintenance.ts`: daily cron job
- `src/server/analytics.ts`, `src/pages/api/analytics.ts`: Home/Insights aggregates
- `src/app/lib/analytics.ts`, `src/app/lib/periods.ts`, `todayOverview()` in `src/app/lib/tasks.ts`
- `src/server/auth.ts`: sessions, users, account deletion
- `src/pages/api/data.ts`, `src/pages/api/history.ts`
- `src/app/lib/store.ts` (sync, outbox, boot), `src/app/lib/idb.ts`, `src/app/lib/outbox.ts` (pure merge/outbox helpers)
- `src/server/ratelimit.ts` (`softRateLimit`), `src/server/maintenance.ts` (cron), `DEPLOYMENT.md`, `tests/measure/`
- `tests/unit/storage.test.ts`, `tests/unit/history.test.ts`, `tests/unit/stubs/d1.ts`
