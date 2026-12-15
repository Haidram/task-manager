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
| `mail_accounts`, `inbox_items` | Gmail/Outlook connections (encrypted tokens) and imported messages (no retention yet: see *Email retention*) | 0001 |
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
- **Clear history:** Settings → Data → Clear History calls `DELETE /api/history` (`clearHistory()`), which deletes
  all of the user's events and occurrences in one batch and bumps the sync version, so every device's cached
  Insights figures are recomputed. Tasks are untouched. Cost: 1 write per deleted row.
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
  - **Permanent deletes** leave a tombstone. Undo re-uploads the task without a base, which clears the tombstone.
    A stale edit *with* a base for a deleted task is refused (`gone`); see *Sync conflicts (phase 6)*.
  - **Index writes:** existing tasks are written with an upsert whose `SET` lists only the plain columns plus the
    indexed columns that changed. Listing an indexed column rewrites its index entry even when the value is the
    same (measured).
  - **Children:** stale subtasks and dependencies are worked out in JavaScript from the stored rows and deleted by
    key.
  - **Task limit:** checked against `sync_state.task_count`. An exact count runs only when the counter says the limit
    would be passed, and it repairs the counter.
  - **Response:** `{ version, bumped, conflicts, gone }`. When `bumped` and the client's cursor is `version - 1`, the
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

## Gmail and Outlook (phase 6)

- **Badge:** the sidebar uses `GET /api/inbox?counts=1`. It runs one capped count of `new` items on the
  `inbox_user_status` index (`LIMIT 999`), and no item rows are read. The browser caches the count for 2 minutes per
  account in sessionStorage, and Inbox actions update that cache. The list view also stopped counting converted and
  archived items, which the UI never showed.
- **Known-id check:** only the ids the provider just listed (at most 25) are looked up, through the
  `(account_id, external_id)` unique index. Before, every message ever imported for the mailbox was read.
- **Bounded, resumable sync:**
  - Each request has a budget of 40 outbound calls (`SUBREQUEST_BUDGET`); the Free plan allows 50 per invocation.
  - Mailboxes are synced one after another against that budget, and Gmail metadata fetches stop when it runs out.
  - An unfinished mailbox keeps its old `last_sync_at`, so it stays due, and the response says `more: true`.
  - The client makes up to 4 rounds. Only the first is forced, so mailboxes that finished aren't fetched again.
  - The OAuth callback syncs with 35 calls, which leaves room for the token exchange.
- **Incremental:** both providers return the newest 25 matching messages from the last 60 days. Only ids the database
  doesn't have yet are fetched (Gmail) or inserted (both). Outlook now applies the 60-day window too, as the
  privacy policy says; before, it imported flagged mail of any age.
  - Gmail's History API and Graph delta queries were not adopted. Neither notices a star or flag added to older
    mail, and each needs a stored cursor, which means a schema migration. With at most 25 ids per list, the id diff
    already costs 1 list call plus 1 call per new message.
- **No duplicates or extra writes:**
  - `UNIQUE (account_id, external_id)` with `INSERT OR IGNORE`, in one `json_each` statement.
  - A sync that finds nothing new writes only `last_sync_at` (1 row, measured).
  - The Inbox page skips its automatic sync if this tab synced in the last 2 minutes. *Sync now* and a newly
    connected mailbox always sync.
- **Unchanged:** OAuth, scopes, token encryption, disconnect and revoke.

### Email retention (recommendation only: nothing is deleted)

`inbox_items` grows forever. Measured at about 736 bytes per row, including its 3 indexes, which is 10× a history
event. Assuming 1 imported message a day per mailbox, 250 mailboxes add about 67 MB a year.

**Recommendation:** add an `INBOX_RETENTION_DAYS` setting, unset by default, which keeps everything as today. When
set, the daily job would delete `archived` and `converted` items whose `received_at` is older than N days, in
`LIMIT`ed rounds.

- **N must be at least 90.** The import window is 60 days, so a shorter N could re-import an item that's still
  starred or flagged as "new".
- **Linked tasks don't break.** A converted task copies the subject, snippet and link into its own description.
  `inbox_items.task_id` only points from the item to the task.
- **`new` items are never deleted.**
- **Cost:** about 1 write per deleted row plus 3 index writes, so about 4 per row.
- Needs a privacy-policy line before it's enabled.

### Second D1 database for email: not justified yet

- **Storage:** it would move email (~86 MB after the first year at 1,000 users) out of the 500 MB database.
- **Reads and writes:** no saving, because the Free plan's row limits are per account, not per database.
- **Costs:**
  - No transactions or foreign keys across the two databases.
  - Account deletion and disconnect must clean both.
  - A second migration path to maintain.
- **Better first steps:** the retention above, or a shorter history retention, saves more.
- **Revisit** if `inbox_items` passes about 150 MB.

## Sync conflicts (phase 6)

- **No resurrection:**
  - A device that sends an edit for a task with a base version proves the server had that task.
  - If the task no longer exists, it was permanently deleted after that copy. The edit is refused and returned
    in `gone`, and the client drops the task and says so.
  - This needs no tombstone, so it still works after tombstones expire at 90 days. A device that reconnects later
    first gets a `reset` (full sync), then its pending edit is refused the same way.
- **Undo is still allowed:**
  - The device that deleted the task drops its base once the delete is saved, even if the task was re-created
    while the request was in flight.
  - Its undo uploads without a base, which re-creates the task and clears the tombstone.
- **Unaffected:** Trash and restore are ordinary edits (`deleted_at`), and clients without bases keep
  last-write-wins.
- **Tests** (`sync.test.ts`):
  - simultaneous edits from the same base;
  - offline edit after a delete on another device;
  - undo after delete;
  - trash and restore;
  - an expired tombstone;
  - another account's task id (refused, other account untouched);
  - account deletion (every table).
  - Account switching in the browser is handled by the per-user IndexedDB record and the user check on pull.
    The new per-account cache keys are covered under *Privacy and security*.

## Home vs Insights (phase 6)

Both now use the same definitions:

- completions = done one-time tasks, including recurring instances, not in Trash;
- on-time = completed by the deadline, with all-day deadlines lasting to the end of the local day;
- days in the browser's local zone (Insights sends the IANA zone);
- streak = consecutive days with any completion or perpetual log, today doesn't break it, 365-day window
  (Home's cap was 366).

The server's active-days query now ignores perpetual or recurring occurrences of tasks in Trash, and perpetual
tasks marked done, as Home does. `analytics.test.ts` checks that `localMomentum()` and `readAnalytics(days=7)`
give the same results on one dataset.

- **Known difference:** occurrences of tasks that were permanently deleted still count in Insights, because
  history is kept 400 days, while the browser no longer has them.
- **Read cost:** the trash check adds about 44 reads to a 7-day Insights request on a 2,000-task workspace
  (measured).

## Privacy and security (phase 6)

- **Backups:**
  - D1 Time Travel keeps 7 days on Free and 30 days on Paid.
  - The privacy policy now says so. It also says that the optional pre-deploy SQL exports are stored encrypted and
    deleted within 30 days, and it mentions the sessionStorage caches.
- **Retention claims match the code:**
  - Trash: 30 days.
  - History and occurrences: 400 days.
  - Tombstones: 90 days.
  - Rate-limit rows: 1 day.
  - Expired sessions: daily cleanup.
  - Imported email: until disconnect or account deletion.
  - The 60-day import window now holds for Outlook too.
- **User isolation:**
  - Every API route calls `requireUser`, and every query filters by the session user.
  - The mailbox filter update now also checks `user_id`, as defence in depth: the row was already loaded with a
    user check.
  - IndexedDB holds one record per user id, and a pull refuses another user's record.
  - **Fixed:** the Insights cache in sessionStorage wasn't keyed by account. After signing out and in as someone
    else in the same tab, the second account could briefly see the first account's figures if its sync version
    was lower. Insights and the inbox badge now use `userScopedKey()`.
- **Tokens and secrets:**
  - Mailbox tokens use AES-GCM with a random 96-bit IV per value; the key is the `ENCRYPTION_KEY` Workers Secret,
    32 bytes, checked at load.
  - Tokens never reach the browser (`publicAccount`, tested).
  - Sessions are stored as SHA-256 hashes.
  - All OAuth credentials are `bindings.secret()`, and `.dev.vars` and `.env` are git-ignored.
  - No secret literals are in tracked source.
  - `dev-login` returns 404 outside dev builds.

## Capacity and cost (re-measured December 2026)

**Measured:**

- `npm run measure` reads D1's own row counters on a real local D1 (workerd). Results:
  - `tests/measure/results-after.json` (operations);
  - `results-migration.json` (migrations);
  - `results-storage.json` (bytes per row, from SQLite `dbstat` with 4 KB pages, as in D1).
- CPU figures there are Node time including the local proxy, so they're noisy upper bounds and not Worker CPU.

| Operation | Phase 5 | Phase 6 |
| --- | --- | --- |
| Inbox badge, 100 imported (25 new) | 153 reads | **27 reads**, and cached 2 min in the browser |
| Inbox list (New tab) | (same request as badge) | 78 reads |
| Mailbox known-id check | 100 reads, grows with every import | **75 reads, constant** (25 ids × 3) |
| Mailbox sync with nothing new | 1 write | 1 write (measured) |
| Insights 7 days, 2,000 tasks | 4,678 reads | 4,722 reads (trash check) |
| Every task operation, sync and cron figure | | unchanged, within ±1% |

**Bytes per row, including the table's indexes and page slack (measured):**

| Table | Bytes/row | Table | Bytes/row |
| --- | --- | --- | --- |
| `inbox_items` | 736 | `tasks` (4 indexes) | 369 |
| `task_tombstones` (2 indexes) | 159 | `sessions` | 197 |
| `subtasks` | 96 | `task_occurrences` | 87 |
| `categories` | 85 | `task_events` | **72** |
| `user_state` | ~12,500 per user (60 notifications) | `mail_accounts` | ~920 |

**Assumptions, per active user per day:**

- 20 page loads, 20 saves, 1 bulk edit of 20 tasks, 10 tab-focus checks and 2 Insights views;
- 30% of users use two devices and switch 4 times a day;
- 1 full sync a month;
- 25 history events and 2 occurrences.

**Assumptions, per registered user:**

- 155 tasks (5 in Trash), 1.5 subtasks per task, 6 categories, 3 sessions, 30 tombstones;
- 25% have a mailbox, holding 465 items after a year (1 import a day).

**Other assumptions:**

- The badge request is made on about a third of page loads (the cache absorbs the rest).
- 2 ms CPU per request.
- +10% for free pages and the schema.

| Per active user per day | Phase 5 model | Phase 6 |
| --- | --- | --- |
| Rows read | ~3,280 | **~2,480** (badge 825 → 30) |
| Rows written (saves, history, inbox) | ~155 | ~155 |
| History and occurrence cleanup, steady state | +27 | +27 |
| Worker requests | ~76 | **~62** |
| CPU | ~150 ms | ~125 ms |

**1,000 registered users, by daily active share (Free plan: 5M reads, 100k writes, 100k requests a day):**

| Daily active | Reads/day | Writes/day (with cleanup) | Requests/day |
| --- | --- | --- | --- |
| 20% | 0.50M (10%) | 36k (36%) | 12k (12%) |
| 40% | 0.99M (20%) | 73k (**73%**) | 25k (25%) |
| 60% | 1.49M (30%) | 109k (**109%: over the limit**) | 37k (37%) |

Writes, not reads, are the binding limit. Cleanup writes in steady state are 5.4k, 10.8k and 16.2k a day.

**Database size at 1,000 users, in steady state (history full), +10%:**

| Daily active | 180-day history | 365-day | 400-day (current) |
| --- | --- | --- | --- |
| 20% | 282 MB | 363 MB | 378 MB |
| 40% | 360 MB | 521 MB (**over 500**) | 551 MB (**over 500**) |
| 60% | 439 MB | 680 MB | 725 MB |

**Breakdown at 40% active and 400 days:**

| Part | Size |
| --- | --- |
| `task_events` | 288 MB |
| Workspaces (tasks 57 KB, subtasks 22 KB, `user_state` 12.5 KB, tombstones 5 KB, other 3 KB per user) | 100 MB |
| `inbox_items` (grows about 67 MB a year with no retention) | 86 MB |
| `task_occurrences` | 28 MB |
| `mail_accounts`, sessions, `rate_limits`, schema, `d1_migrations` | about 1 MB |
| Overhead | 10% |

The phase-5 figure of about 380 MB was too low. It used about 80 bytes per event but left out email growth,
`user_state`, tombstones and index slack.

**Cost:**

- 1,000 users at 20–40% active fit the Free plan for requests and reads.
- At 40% active, writes are at 73% and storage passes 500 MB once history fills, about 13 months after launch.
- On Workers Paid ($5/month: 50M writes, 25B reads, 5 GB included) every scenario above costs **$5**.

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
- Phase 6 (production readiness):
  - **Inbox:** counts-only cached badge; known-id lookup bounded to the listed ids; sync in bounded, resumable
    batches under the subrequest budget; 60-day window for Outlook; no automatic sync within 2 minutes.
  - **Sync:** stale offline edits can't resurrect permanently deleted tasks, and undo and Trash still work.
  - **Analytics:** Home and Insights use the same streak and completion rules, checked by a test.
  - **Privacy:** backup retention corrected, and caches scoped per account.
  - **New accounts start empty;** sample data is opt-in (Settings → Load Sample Data). **Clear History** button.
  - **Measurement:** migration cost (`tests/measure/migration.test.ts`), bytes per table
    (`tests/measure/storage.test.ts`), and a recalculated capacity model.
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
- **Decide history retention before about 1,000 users** (see *Capacity*): 400 days doesn't fit 500 MB at 40%
  daily active. Calendar still reads the synced store directly; it could show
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
- Production: apply pending migrations (DEPLOYMENT.md §3 has read-only queries to size them first); the cron trigger deploys with the Worker.
- Email retention setting (`INBOX_RETENTION_DAYS`, ≥ 90) if `inbox_items` grows: designed above, not built.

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
