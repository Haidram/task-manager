# Deployment

How to migrate, back up, deploy and roll back the production Worker and its D1 database from Windows.
Every command is for **PowerShell** (Windows PowerShell 5.1 or PowerShell 7) and runs from the project folder.

> These steps change production. Run them yourself, one section at a time, and read each command's output before
> continuing.

## 0. One-time setup

```powershell
node --version                      # must be 22.23.4 or newer (see package.json "engines")
npm ci                              # exact dependency versions from package-lock.json
npx cf auth login                   # opens the browser; pick the Cloudflare account that owns the app
npx cf d1 list                      # find the "task-manager" database and copy its UUID
$env:DB_ID = "<paste the database UUID>"   # used by the commands below, for this PowerShell window only
```

Secrets (OAuth clients, `ENCRYPTION_KEY`, `ALLOWED_EMAILS`) are set once with `npx cf workers secrets update …`.
See README → *Production secrets*. Never commit `.dev.vars`. **`ENCRYPTION_KEY` must never change**: stored mailbox
tokens can only be decrypted with the key that encrypted them.

## 1. Check the release locally

```powershell
npm run verify:site                 # type check, lint, 102 unit tests, production build
npm run test:browser                # 12 end-to-end tests against the local dev server and local D1
npm run measure                     # optional: D1 rows read/written per operation, migration cost, bytes per table (tests/measure/results-*.json)
```

All three must pass. `npm run measure` doesn't touch production.

## 2. Back up the database

Take two kinds of backup before any migration or deploy.

**a. Time Travel bookmark** (built into D1, free; restores in place). D1 keeps **7 days** of point-in-time history on
the Free plan and **30 days** on Workers Paid. A bookmark older than that can't be restored, so for anything longer,
rely on the SQL export below.

```powershell
npx cf d1 time-travel get-bookmark $env:DB_ID
# Copy the "bookmark" value from the output into a note with today's date and the release you're deploying:
$env:BOOKMARK = "<bookmark>"
```

**b. SQL export** (a file you keep). The `cf` CLI has no export command yet, so use Wrangler through `npx`
(Cloudflare's own CLI, no install or paid service needed):

```powershell
New-Item -ItemType Directory -Force backups | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmm"
npx wrangler@latest d1 export task-manager --remote --output "backups\task-manager-$stamp.sql"
Get-Item "backups\task-manager-$stamp.sql" | Select-Object Name, Length
```

`backups/` holds personal data: keep it out of git (it's in `.gitignore`), store it encrypted, and **delete exports
older than 30 days**. The privacy policy promises this, and these exports are the only backups besides Time Travel.

Export reads every row once. At 1,000 users that's about 1–2 million rows read, a large part of a free day's 5 million,
so on the Free plan export at a quiet time and not more than once a day.

## 3. Apply database migrations

Migrations live in `migrations/` and are **additive and idempotent** (`CREATE … IF NOT EXISTS`, `INSERT OR IGNORE`,
no drops). The Worker also applies pending ones automatically on its first database access, so applying them first
is the safe order, not a requirement.

```powershell
npx cf d1 migrations list $env:DB_ID          # what's pending (applies nothing)
npx cf d1 migrations apply $env:DB_ID          # apply them
npx cf d1 migrations list $env:DB_ID          # should now list nothing
```

To rehearse against the local database first: `npx cf d1 migrations apply $env:DB_ID --local`.

This release adds 0008_calendar.sql for integration settings and a unique task source index. See [Calendar setup](CALENDAR-INTEGRATION.md). Pending ones depend on what production already has:

| Migration | What it does |
| --- | --- |
| `0004_app_data.sql`, `0005_history.sql` | normalised task tables, history (empty when created) |
| `0006_analytics_indexes.sql` | three `(user_id, time)` indexes on `tasks` |
| `0007_sync.sql` | `sync_state` and `task_tombstones`, plus seeding `sync_state` from existing tasks |

### What a migration costs, and why "450,000 writes"

D1 counts every row and **index entry** a statement writes. This release's costs come from two places:

- **`0006_analytics_indexes.sql` builds 3 indexes on `tasks`.**
  - Each build reads the whole table and writes one entry per indexed row:
    - `tasks_user_created` covers every task;
    - `tasks_user_completed` and `tasks_user_due` are partial, covering only tasks with a completion or a deadline.
  - **Writes = tasks + completed tasks + tasks with a deadline**, which is at most 3 × tasks. The "450,000" was
    that upper bound for a *hypothetical* 1,000 users × 150 tasks.
  - **Measured** (`tests/measure/results-migration.json`, real local D1, 1,500 tasks, ⅓ completed, ⅔ with a
    deadline): 3,003 writes and 7,533 reads, so **2.0 writes and 5 reads per task**. At the same mix, the
    hypothetical 1,000 users would need about 300k writes.
- **`0007_sync.sql`** reads every task once (to seed versions) and writes one `sync_state` row per user. Measured:
  1,516 reads and 16 writes for 1,500 tasks and 10 users.
- **If production is still on `0003` (tasks only in the legacy `user_tasks` JSON):**
  - `0004`–`0007` run on empty tables and cost almost nothing (measured: 23 reads and 25 writes in total).
  - The real cost moves to each user's **first load** after the deploy, when their tasks are moved into the tables:
    **measured 1,215 reads and 603 writes for 150 tasks** (about 4 writes per task: the row, its index entries and
    its subtasks).
  - This happens once per user and is spread over the days users return.
  - It would pass 100k writes in a day only if more than about 160 users with about 150 tasks each all returned
    that day.

**Actual cost** depends on your production data. With very few users it's tiny: for example, 5 users × 150 tasks is
at most about 2,300 writes, 2% of a free day. Measure it with the read-only queries below.

### Read-only queries to size the migration (run before applying anything)

These only `SELECT`. Each counts rows, so it costs about one read per row of the table it scans.

```powershell
# 1. Which migrations production already has, and which tables and indexes exist
npx cf d1 query $env:DB_ID --sql "SELECT name, applied_at FROM d1_migrations ORDER BY id"
npx cf d1 query $env:DB_ID --sql "SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY type, name"

# 2. If the tasks table exists: the cost of 0006 (skip an index that is already listed by query 1)
npx cf d1 query $env:DB_ID --sql "SELECT COUNT(*) AS tasks, COUNT(DISTINCT user_id) AS users, SUM(completed_at IS NOT NULL) AS completed, SUM(due_at IS NOT NULL) AS with_due, COUNT(*) + SUM(completed_at IS NOT NULL) + SUM(due_at IS NOT NULL) AS est_0006_writes, 5 * COUNT(*) AS est_0006_reads FROM tasks"

# 3. The cost of 0007: at most one write per user with tasks or preferences, one read per task
npx cf d1 query $env:DB_ID --sql "SELECT (SELECT COUNT(DISTINCT user_id) FROM tasks) + (SELECT COUNT(*) FROM user_preferences) AS est_0007_writes, (SELECT COUNT(*) FROM tasks) AS est_0007_reads"

# 4. Legacy data still to move on first load: about 4 writes and 8 reads per task, per user
#    (if user_preferences doesn't exist yet, every user_tasks row counts: drop the WHERE clause)
npx cf d1 query $env:DB_ID --sql "SELECT COUNT(*) AS legacy_tasks, COUNT(DISTINCT user_id) AS legacy_users, 4 * COUNT(*) AS est_writes, MAX(n) AS largest_user FROM (SELECT user_id, COUNT(*) OVER (PARTITION BY user_id) AS n FROM user_tasks u WHERE NOT EXISTS (SELECT 1 FROM user_preferences p WHERE p.user_id = u.user_id))"

# 5. Context: users and imported email
npx cf d1 query $env:DB_ID --sql "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM inbox_items) AS inbox_items"
```

**Decision rule:**

- If `est_0006_writes + est_0007_writes` is under 50k, apply now on the Free plan.
- Choose a time just after 00:00 UTC, when the daily counters reset, so saves keep half a day's headroom.

### Free-tier strategy (safe and, where possible, resumable)

1. **Apply manually before deploying,** and confirm `migrations list` shows nothing pending.
   - The Worker also applies pending migrations on its first database access.
   - If that failed (for example at the daily write limit), every request would retry it and fail until 00:00 UTC.
2. **Each migration file runs as one transaction.** A failure leaves nothing half-applied, so re-running is safe:
   every statement is `IF NOT EXISTS` or `INSERT OR IGNORE`.
3. **Index builds (`0006`) can't be split or resumed:** SQLite builds an index in one statement. The only free-tier
   option is to apply them while `tasks` is small, which is the case now.
   - At hypothetical scale (more than about 80k estimated writes), the choices are a day on Workers Paid or a
     maintenance window that rebuilds `tasks` in chunks across several days. Both need your decision.
4. **The legacy move is resumable by design.** It runs per user, in one batch, on that user's first load. A user
   whose move fails (for example at the write limit) is simply moved on their next load. Nothing else is needed at
   the current user count.
5. **Rehearse locally:** `npx cf d1 migrations apply $env:DB_ID --local`, then `npm run measure` for the measured
   per-task figures.

## 4. Deploy the Worker

```powershell
npm run build
npx cf deploy --message "Release $(Get-Date -Format yyyy-MM-dd): incremental sync, IndexedDB, cost work"
```

The cron trigger (`17 3 * * *` UTC) is part of `cloudflare.config.ts` and deploys with the Worker.

### Smoke test (a minute, right after deploying)

1. Open the site, sign in, and confirm Home loads. In DevTools → Network, a second page load should make a single
   `GET /api/data?since=…` request, plus `GET /api/inbox?counts=1` at most every 2 minutes, with no `/api/me`
   call.
2. Create a task, wait for “Saved”, reload: the task is still there.
3. On a second browser or device, open Tasks: the new task appears.
4. Open Insights: figures load, and Home's streak matches Insights' current streak.
5. With a mailbox connected, open Inbox: one `POST /api/inbox/sync` (none if this tab synced in the last 2 minutes);
   *Sync now* imports new starred or flagged mail.
6. Watch logs for errors for a few minutes: `npx cf observability tail` (pick the Worker when asked).

## 5. Roll back

### Worker code (seconds; no data change)

```powershell
npx cf workers versions list --worker task-tracker-application        # newest first; note the previous version's id
$versions = '[{"version_id":"<previous version id>","percentage":100}]'
npx cf workers deployments create --worker task-tracker-application --strategy percentage --versions $versions
npx cf workers deployments list --worker task-tracker-application    # confirm 100% on the previous version
```

The database needs no change for a code rollback: migrations 0006–0007 only add tables and indexes, and older code
ignores them. This release's code changes need no data changes either way. (Older code accepts stale edits to
deleted tasks again, as before.)

**Rolling back past this release, and later forward again.** Code from before this release writes
`tasks.synced_at` as a timestamp and doesn't update `sync_state`. If any saves happen on the old code, then after you
deploy this release again run this once, so every device picks up those edits on its next sync:

```powershell
npx cf d1 query $env:DB_ID --sql "UPDATE sync_state SET version = (SELECT MAX(synced_at) FROM tasks t WHERE t.user_id = sync_state.user_id) + 1 WHERE EXISTS (SELECT 1 FROM tasks t WHERE t.user_id = sync_state.user_id AND t.synced_at > sync_state.version)"
```

### Database contents (minutes; overwrites everything written since the bookmark)

Only for data loss or corruption, never for an ordinary code problem: **every change made after the bookmark is
lost**, including users' saves.

```powershell
npx cf d1 time-travel restore $env:DB_ID --bookmark $env:BOOKMARK --dry-run   # check what would happen
npx cf d1 time-travel restore $env:DB_ID --bookmark $env:BOOKMARK
```

You can also restore to a time instead of a bookmark: `--timestamp 2026-12-15T09:00:00Z`.

Browsers keep their own copy (IndexedDB) and a sync cursor. After a restore, cursors can be newer than the restored
database's versions, so devices would see “unchanged”. Make every device do a full sync once:

```powershell
npx cf d1 query $env:DB_ID --sql "UPDATE sync_state SET pruned_version = version + 1000000000000000"
```

(Cursors below `pruned_version` get a `reset`, and the client then pages through the full workspace. Edits still
queued in a browser are uploaded afterwards, so nothing typed offline is lost.)

The SQL export from step 2b is the last resort when Time Travel no longer covers the date. Importing it needs an
empty database: create one, run `npx wrangler@latest d1 execute <new-db-name> --remote --file backups\<file>.sql`,
then point the `DB` binding in `cloudflare.config.ts` at it and deploy.

## 6. Watch usage and limits

- Dashboard → Workers & Pages → D1 → `task-manager` → **Metrics** (rows read/written per day) and **Storage**.
- From the CLI: `npx cf d1 insights queries $env:DB_ID` lists the most expensive queries.
- Free-plan limits that matter for this app: 5M rows read/day, **100k rows written/day**, **500 MB per database**,
  100k Worker requests/day, 10 ms CPU per request. IMPLEMENTATION.md → *Capacity and cost* has the measured costs and
  the estimates. Move to Workers Paid ($5/month) before writes pass about 70k/day or the database passes 400 MB.
  At 1,000 users and 40% daily active, the current 400-day history retention reaches about 550 MB within about
  13 months, so decide on retention or Paid before then.
- Size per table: `npx cf d1 query $env:DB_ID --sql "SELECT COUNT(*) FROM task_events"`, and the same for
  `inbox_items`. Multiply by about 72 and 736 bytes respectively (measured).
