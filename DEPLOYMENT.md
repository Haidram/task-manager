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
npm run verify:site                 # type check, lint, 89 unit tests, production build
npm run test:browser                # 10 end-to-end tests against the local dev server and local D1
npm run measure                     # optional: D1 rows read/written per operation (writes tests/measure/results-after.json)
```

All three must pass. `npm run measure` doesn't touch production.

## 2. Back up the database

Take two kinds of backup before any migration or deploy.

**a. Time Travel bookmark** (built into D1, free; restores in place; 7 days of history on the Free plan, 30 on Paid):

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

`backups/` holds personal data: keep it out of git (it's in `.gitignore`), store it encrypted, and delete old
exports according to the privacy policy (backups are described there as kept for up to 30 days).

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

This release adds:

| Migration | What it does | One-off cost |
| --- | --- | --- |
| `0006_analytics_indexes.sql` | three `(user_id, time)` indexes on `tasks` | reads every task row once and writes one index row per indexed value |
| `0007_sync.sql` | `sync_state`, `task_tombstones`, and seeding `sync_state` from existing tasks | reads every task row once; writes one row per user |

For 1,000 users with about 150 tasks each, that's roughly 150k reads and up to 450k index writes. **On the Free
plan, 450k writes is more than the 100k daily limit**, so either apply the migrations on the Paid plan, or apply them
while the database is small. Once the daily write limit is reached, D1 rejects writes (including saves) until
00:00 UTC.

## 4. Deploy the Worker

```powershell
npm run build
npx cf deploy --message "Release $(Get-Date -Format yyyy-MM-dd): incremental sync, IndexedDB, cost work"
```

The cron trigger (`17 3 * * *` UTC) is part of `cloudflare.config.ts` and deploys with the Worker.

### Smoke test (a minute, right after deploying)

1. Open the site, sign in, and confirm Home loads. In DevTools → Network, a second page load should make a single
   `GET /api/data?since=…` request (plus the inbox badge), with no `/api/me` call.
2. Create a task, wait for “Saved”, reload: the task is still there.
3. On a second browser or device, open Tasks: the new task appears.
4. Open Insights: figures load.
5. Watch logs for errors for a few minutes: `npx cf observability tail` (pick the Worker when asked).

## 5. Roll back

### Worker code (seconds; no data change)

```powershell
npx cf workers versions list --worker task-tracker-application        # newest first; note the previous version's id
$versions = '[{"version_id":"<previous version id>","percentage":100}]'
npx cf workers deployments create --worker task-tracker-application --strategy percentage --versions $versions
npx cf workers deployments list --worker task-tracker-application    # confirm 100% on the previous version
```

The database needs no change for a code rollback: migrations 0006–0007 only add tables and indexes, and older code
ignores them.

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
