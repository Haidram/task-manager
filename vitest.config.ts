import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Server modules import the Workers runtime; tests use a small stand-in.
      'cloudflare:workers': fileURLToPath(new URL('./tests/unit/stubs/cloudflare-workers.ts', import.meta.url)),
    },
  },
});
