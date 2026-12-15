import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'task-tracker-application',
    compatibilityDate: '2026-09-23',
    // Astro's handler plus a scheduled() handler for maintenance (trash purge after 30 days).
    entrypoint: './src/worker.ts',
    // Daily at 03:17 UTC.
    triggers: [triggers.scheduled({ schedule: '17 3 * * *' })],
    env: {
      // Users, sessions, connected mailboxes and imported inbox items.
      DB: bindings.d1({ name: 'task-manager' }),
      // OAuth apps for sign-in and mailbox access (see README → Email integrations).
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      MICROSOFT_CLIENT_ID: bindings.secret(),
      MICROSOFT_CLIENT_SECRET: bindings.secret(),
      // 32-byte base64 key used to encrypt stored mailbox tokens.
      ENCRYPTION_KEY: bindings.secret(),
      // Who may sign in: "*" for everyone, or comma-separated emails / @domain.com entries.
      ALLOWED_EMAILS: bindings.secret(),
    },
  },
});
