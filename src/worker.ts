import { handle } from '@astrojs/cloudflare/handler';
import { runMaintenance } from './server/maintenance';

/**
 * Worker entrypoint: Astro serves every request (same as the adapter's default entrypoint);
 * the daily Cron Trigger declared in cloudflare.config.ts runs database maintenance.
 */
export default {
  fetch: handle,
  async scheduled(_controller, _env, ctx) {
    ctx.waitUntil(runMaintenance());
  },
} satisfies ExportedHandler<Env>;
