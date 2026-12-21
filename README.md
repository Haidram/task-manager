# Task Manager

**A full-stack task and calendar app with Google/Microsoft sign-in, Gmail and Outlook integration, and Cloudflare D1 storage.**

[![Live demo](https://img.shields.io/badge/Live-Demo-2EA44F?style=flat-square)](https://task-tracker-application.siddiquisaahab28.workers.dev/)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Astro](https://img.shields.io/badge/Astro-BC52EE?style=flat-square&logo=astro&logoColor=white)
![Preact](https://img.shields.io/badge/Preact-673AB8?style=flat-square&logo=preact&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=flat-square&logo=cloudflare&logoColor=white)
![Cloudflare D1](https://img.shields.io/badge/Cloudflare_D1-F38020?style=flat-square&logo=cloudflare&logoColor=white)

**Live demo:** [task-tracker-application.siddiquisaahab28.workers.dev](https://task-tracker-application.siddiquisaahab28.workers.dev/)

## Overview

A task manager built with Astro, Preact, Tailwind CSS 4 and TypeScript, deployed to Cloudflare Workers.

### Technology stack

| Layer | Technology |
| --- | --- |
| Frontend | Astro, Preact, Preact Signals, Tailwind CSS 4, TypeScript |
| Backend | Astro API routes on Cloudflare Workers |
| Database | Cloudflare D1 (SQLite) with versioned migrations |
| Auth & integrations | OAuth 2.0 via [arctic](https://arcticjs.dev/) (Google, Microsoft), Gmail API, Microsoft Graph |
| Parsing | chrono-node (natural-language dates) |
| Quality | Vitest, Playwright, Biome, GitHub Actions |

### Architecture

```text
Browser (Preact app, localStorage cache)
   │  sync edits
   ▼
Astro API routes on Cloudflare Workers ── src/pages/api/
   ├─ Auth & sessions ── OAuth with Google / Microsoft
   ├─ Mail sync ──────── Gmail API / Microsoft Graph (read-only)
   └─ Data access ────── Cloudflare D1 (accounts, sessions, mailboxes, inbox items, tasks, settings, rate-limit counters)
```

### Engineering highlights

- **Security:** mailbox access is read-only, only minimal message metadata is stored, and OAuth tokens are AES-GCM encrypted at rest
- **Abuse protection:** rate limits on sign-in attempts, mailbox syncs and inbox updates, with counters stored in D1
- **Offline-first:** the browser keeps a local copy so the app opens instantly and works offline, then syncs to the server
- **Schema management:** versioned D1 migrations applied automatically on first request
- **Privacy:** users can delete their account and all server-side data

---

**Current status:** anyone can sign in with Google or Microsoft (or you can limit sign-in to an allow
list), and can connect Gmail and Outlook to bring starred/flagged email into the Inbox. Accounts, sessions, connected
mailboxes, inbox items and each user's tasks and settings are stored in Cloudflare D1. The browser keeps
a copy in `localStorage` so the app opens instantly and works offline; edits sync to the server
automatically (`src/app/lib/store.ts` → `/api/data`). Tasks are private to each account; there's no
shared team workspace yet.

### Features

- Home dashboard, Inbox, Calendar (day/week/month with drag-and-drop), Tasks (list and Kanban), Insights
- Natural-language quick add: `Review budget friday 2pm #work !high @diego`
- Subtasks, dependencies, recurring and perpetual tasks, reminders, smart daily planning
- Command palette (`Ctrl/⌘ K`), keyboard shortcuts (`?`), undo (`Ctrl/⌘ Z`), trash with 30-day recovery
- Light, dark and system themes; responsive layout with a collapsible sidebar

### Email integrations (Gmail & Outlook)

Sign-in and mailbox access use OAuth apps you create once. Access to mail is **read-only**. Only the
subject, sender, a short preview and a link are stored; tokens are AES-GCM encrypted at rest.

**1. Google (sign-in + Gmail)** at [console.cloud.google.com](https://console.cloud.google.com)
1. Create a project, then enable the **Gmail API** (APIs & Services → Library).
2. Configure the OAuth consent screen (Google Auth Platform):
   - Choose **External**. Set the app home page to the site root and the privacy policy to `/privacy`
     (for example `https://task-tracker-application.siddiquisaahab28.workers.dev/privacy`).
   - Data access: add `openid`, `email`, `profile` and `https://www.googleapis.com/auth/gmail.readonly`.
   - **Public launch:** Audience → **Publish app** (status *In production*). Google sign-in then works for
     everyone. Because `gmail.readonly` is a *restricted* scope, until Google verifies the app people who
     connect Gmail see an "unverified app" warning and only **100 users** in total can connect Gmail.
     Removing that cap needs Google's verification plus a yearly third-party security assessment (CASA).
   - While the app stays in **Testing**, only the addresses listed under *Test users* can sign in with
     Google at all, and Gmail access expires after **7 days** (people click **Reconnect** weekly).
3. Clients → Create client → **Web application**, with these authorized redirect URIs:
   - `http://localhost:4321/api/oauth/google/callback`
   - `https://task-tracker-application.siddiquisaahab28.workers.dev/api/oauth/google/callback`
4. Copy the client ID and secret.

**2. Microsoft (sign-in + Outlook)** at [entra.microsoft.com](https://entra.microsoft.com) → App registrations
1. New registration. Supported account types: **Accounts in any organizational directory and personal
   Microsoft accounts**. Redirect URI (Web): `http://localhost:4321/api/oauth/microsoft/callback`.
2. Authentication → add the second Web redirect URI:
   `https://task-tracker-application.siddiquisaahab28.workers.dev/api/oauth/microsoft/callback`.
3. API permissions → Microsoft Graph → *Delegated*: `User.Read`, `Mail.Read`, `offline_access`,
   `openid`, `profile`, `email`. (Some company tenants require an admin to grant consent.)
4. Certificates & secrets → New client secret. Copy the **Value** (it expires; note the date).
5. Copy the **Application (client) ID** from Overview.

**3. Local secrets:** copy `.dev.vars.example` to `.dev.vars` and fill it in. `ALLOWED_EMAILS` controls
who can sign in: `*` for everyone (public app), or a comma-separated list of emails and/or
`@domain.com` entries (anyone else is refused). Empty means nobody can sign in.
Without OAuth credentials, the local dev server offers a development-only name + email sign-in
(disabled in production builds).

**4. Production secrets** (run once per value, then redeploy with `npx cf deploy`):

```sh
npx cf workers secrets update GOOGLE_CLIENT_ID --worker task-tracker-application --type secret_text --text "…"
npx cf workers secrets update GOOGLE_CLIENT_SECRET --worker task-tracker-application --type secret_text --text "…"
npx cf workers secrets update MICROSOFT_CLIENT_ID --worker task-tracker-application --type secret_text --text "…"
npx cf workers secrets update MICROSOFT_CLIENT_SECRET --worker task-tracker-application --type secret_text --text "…"
npx cf workers secrets update ALLOWED_EMAILS --worker task-tracker-application --type secret_text --text "*"   # or "you@example.com,@yourcompany.com"
# Generate a fresh key for production; don't reuse the local one:
npx cf workers secrets update ENCRYPTION_KEY --worker task-tracker-application --type secret_text --text "$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"
```

Abuse protection: sign-in attempts are limited to 30 per IP per 10 minutes, mailbox syncs and filter
changes to 20 per user per 10 minutes, and inbox updates to 120 per user per minute (counters live in D1).
Users can delete their account and all server-side data from Profile → Delete account.

Changing `ENCRYPTION_KEY` later makes stored mailbox tokens unreadable, so everyone would need to reconnect.

### Calendar integrations

Google Calendar and Outlook Calendar reuse connected mail accounts. In Settings → Integrations, select **Authorize Calendar**, then enable Calendar synchronization independently of Email. Calendar events are read-only and cached in the browser; **Create Task** opens the existing editable form.

See [CALENDAR-INTEGRATION.md](CALENDAR-INTEGRATION.md) for OAuth console configuration, architecture, limits, measured resource costs, capacity assumptions and deployment steps. Migration `0008_calendar.sql` adds integration settings and a unique calendar-source index; it does not store events.

### Code layout

- `src/server/` — auth and sessions, OAuth (arctic), D1 access, token encryption, Gmail/Outlook sync
- `src/pages/api/` — API routes (session, OAuth, integrations, inbox)
- `migrations/` — versioned D1 schema; pending files are applied automatically on first request (see `IMPLEMENTATION.md`)
- `src/app/lib/` — data model, store (persistence, undo, actions), parsing, recurrence, planning
- `src/app/components/`, `src/app/views/`, `src/app/ui/` — Preact UI
- `src/pages/` — Astro routes; `/app/*` pages mount the app island
- `tests/unit/` — logic tests; `tests/browser/` — Playwright flows

<!-- new-site:readme-v2 -->
## Local development

This Astro project uses npm, TypeScript, Tailwind CSS 4 and the Cloudflare adapter.
Use a current Node.js 24 LTS or compatible newer even release. From the project root
run `npm ci` after cloning, then `npm run dev`. Open the URL printed by Astro.

### Project files

- `src/pages/` contains routes. Import `src/styles/site-theme.css` once in the shared layout when adding pages.
- `DESIGN.md` describes the public pages and app views. The root `data-theme` attribute accepts `light` or `dark`.
- Claude Code reads project skills from `.claude/skills/`. Approve the Astro Docs server in `/mcp` if needed.
- The starter requires no API keys. Use local `.env` or `.dev.vars` files for development secrets. Only public values belong in `PUBLIC_*` variables. Configure production secrets in Cloudflare.

### Checks and release

| Command | Purpose |
| --- | --- |
| `npm run verify:site` | Astro diagnostics, Biome lint, Vitest and production build |
| `npx playwright install chromium` | One-time local browser download |
| `npm run test:browser` | Playwright smoke test using port 4379 |
| `npm run build` | Create the production build |

GitHub Actions runs the checks and browser test on pushes and pull requests.
The checks do not publish the site. For Workers, connect your GitHub repository
in Cloudflare, confirm the Worker name and production branch, and configure
the deployment separately. Use `npm run build` for the build step.
