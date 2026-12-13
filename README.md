# Task Manager

A task manager built with Astro, Preact, Tailwind CSS 4 and TypeScript, deployable to Cloudflare Workers.

**Current status:** team members sign in with Google or Microsoft (limited to an allow list), and can
connect Gmail and Outlook to bring starred/flagged email into the Inbox. Accounts, sessions, connected
mailboxes and inbox items are stored in Cloudflare D1. Tasks themselves are still stored in each
user's browser (`localStorage`, kept separately per account); moving tasks to D1 is the next step.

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
   - If your team uses **Google Workspace**, choose **Internal**: no review needed and no expiry limit.
   - Otherwise choose **External** and keep it in **Testing**. Add each teammate's Google address under
     *Test users* (max 100). Note: in Testing, Google expires mail access after **7 days**, so people click
     **Reconnect** in Settings weekly. Publishing removes this but requires Google's verification review.
   - Data access: add `openid`, `email`, `profile` and `https://www.googleapis.com/auth/gmail.readonly`.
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

**3. Local secrets:** copy `.dev.vars.example` to `.dev.vars` and fill it in. `ALLOWED_EMAILS` is a
comma-separated list of emails and/or `@domain.com` entries; anyone else is refused.
Without OAuth credentials, the local dev server offers a development-only name + email sign-in
(disabled in production builds).

**4. Production secrets** (run once per value, then redeploy with `npx cf deploy`):

```sh
npx cf workers secrets update GOOGLE_CLIENT_ID --worker task-tracker-application --text "…"
npx cf workers secrets update GOOGLE_CLIENT_SECRET --worker task-tracker-application --text "…"
npx cf workers secrets update MICROSOFT_CLIENT_ID --worker task-tracker-application --text "…"
npx cf workers secrets update MICROSOFT_CLIENT_SECRET --worker task-tracker-application --text "…"
npx cf workers secrets update ALLOWED_EMAILS --worker task-tracker-application --text "you@example.com,@yourcompany.com"
# Generate a fresh key for production; don't reuse the local one:
npx cf workers secrets update ENCRYPTION_KEY --worker task-tracker-application --text "$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"
```

Changing `ENCRYPTION_KEY` later makes stored mailbox tokens unreadable, so everyone would need to reconnect.

### Code layout

- `src/server/` — auth and sessions, OAuth (arctic), D1 access, token encryption, Gmail/Outlook sync
- `src/pages/api/` — API routes (session, OAuth, integrations, inbox)
- `migrations/` — D1 schema (also applied automatically on first request)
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
