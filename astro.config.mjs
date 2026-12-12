// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import preact from '@astrojs/preact';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  adapter: cloudflare(),
  // The demo keeps data in the browser, so no server session store is needed yet.
  session: false,
  // The dev toolbar overlays the page bottom, which gets in the way of browser tests.
  devToolbar: { enabled: process.env.PLAYWRIGHT !== '1' },
  integrations: [preact()],
  vite: { plugins: [tailwindcss()] },
});
