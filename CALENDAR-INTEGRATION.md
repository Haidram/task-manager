# Calendar integration

## Setup and release

1. In [Google Cloud](https://console.cloud.google.com/), open the Gmail OAuth project. Enable Google Calendar API. In Google Auth Platform → Data Access add `https://www.googleapis.com/auth/calendar.events.readonly` and `https://www.googleapis.com/auth/calendar.calendarlist.readonly`. Keep Gmail and identity scopes. Review test users and submit updated consent and privacy disclosures for verification as applicable. See [Google incremental consent](https://developers.google.com/identity/protocols/oauth2/web-server#incrementalAuth).
2. In [Entra](https://entra.microsoft.com/), open the existing app registration → API permissions → Microsoft Graph → Delegated permissions. Add `Calendars.Read` for event previews, retain Mail.Read, User.Read, offline_access and identity permissions. Grant tenant consent where required. See [calendarView](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0).
3. Verify the existing Web redirect URIs at each origin, including localhost, ending in `/api/oauth/google/callback` and `/api/oauth/microsoft/callback` respectively. Keep existing secrets and encryption key.
4. Run the local checks in [DEPLOYMENT.md](DEPLOYMENT.md). After approval, back up D1, review pending migrations and apply them using section 3, then run `npm run build` and `npx cf deploy`. The Worker also auto-applies pending migrations on first DB access. Migration 0008 scans tasks once to build a partial unique index. Check for preexisting duplicate calendar sources before rollout. Rollback can restore the previous Worker while keeping the additive schema.
5. In Settings → Integrations authorize Calendar separately on each mailbox. Verify both providers with live test accounts, including refresh after expiry, a recurring exception, an all-day date across DST, denied consent and mail-only operation. Automated provider responses are simulated.

## Flow and files

- OAuth start and callback in src/pages/api/oauth/[provider], src/server/oauth.ts, mail.ts and accounts.ts reuse encrypted credentials. Integration routes and inbox/sync.ts use optional integration_settings rows. Missing settings mean email on and calendar off. Disabling sync retains the grant. Disconnect removes settings by cascade.
- Calendar.tsx and CalendarMobile.tsx use CalendarSources.tsx, TimeGrid.tsx, MobileDates.tsx and lib/calendar-view.ts. An authenticated integrations request verifies identity on page entry. Then calendar-client.ts and calendar-cache.ts check each selected account and visible range. A fresh hit skips the calendar endpoint. Stale entries display during refresh. Web Locks serialize requests in supporting browsers. No polling or cron. Cleanup runs on access. Login.tsx, session.ts, store.ts, inbox.ts and calendar-privacy.ts invalidate browser data across tabs.
- src/pages/api/calendar.ts checks ownership and limits ranges to 43 days. src/server/calendar.ts reads expanded occurrences with at most 12 provider requests including refresh, eight calendars and 2,000 events per account. Partial results are flagged. Calendars beyond the first eight are omitted. Google descriptions are shortened to 2,000 characters and Outlook uses bodyPreview.
- src/lib/calendar.ts encodes provider, account, calendar and occurrence ID into tasks.source. The existing editor and /api/data save user-created tasks through userdata.ts. Migration 0008_calendar.sql enforces uniqueness including trash. Permanent deletion frees the reference. External display objects stay outside task state and KPIs. No new database, dependencies or scheduled jobs.

## Capacity

Compare tests/measure/results-pre-calendar.json with results-after.json and results-calendar.json. Local workerd counters for a 300-task full sync stayed at 799 reads and zero writes. Ordinary creation stayed at 20 reads and six writes. Known mail IDs stayed at 75 reads. Migration checks increased from seven to eight reads per isolate. Node proxy CPU cannot predict Worker CPU.

Assume 20% daily active, the existing IMPLEMENTATION.md workload of 2,480 reads, 182 writes including cleanup and 62 requests per active user. For a conservative calendar scenario every active user opens Calendar once with one account, one calendar and two uncached ranges of 100 events each. One token refresh per day adds one read and one write. Account listing costs five reads and each range costs four. Daily additions are 14 reads, one write and three requests. Conversions replace ordinary creates in this model, with extra source index and lookup costs excluded. Additional accounts, page reloads, session renewals and throttling change totals.

| Registered | Active | Daily reads before → after | Writes before → after | Requests before → after |
|---:|---:|---:|---:|---:|
|100|20|49,600 → 49,880|3,640 → 3,660|1,240 → 1,300|
|500|100|248,000 → 249,400|18,200 → 18,300|6,200 → 6,500|
|1,000|200|496,000 → 498,800|36,400 → 36,600|12,400 → 13,000|
|5,000|1,000|2,480,000 → 2,494,000|182,000 → 183,000|62,000 → 65,000|

[D1 daily quotas](https://developers.cloudflare.com/d1/platform/pricing/) imply about 546 active users by writes alone. [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) also apply. Existing history and email storage may bind earlier. The existing 20% active model estimates 378 MB per 1,000 registered users after history fills, before additional credentials, settings and linked tasks. At 5,000 that extrapolates to 1.89 GB, above a single free database. No ordinary event contributes permanent storage.
