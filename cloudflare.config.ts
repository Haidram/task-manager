import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'task-tracker-application',
    compatibilityDate: '2026-09-23',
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
      // Comma-separated emails (or @domain.com entries) allowed to sign in.
      ALLOWED_EMAILS: bindings.secret(),
    },
  },
});
