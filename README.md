# task-tracker-application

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
