import { defineConfig } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:4379';
export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.pw.mjs',
  workers: 1,
  // The dev server compiles each page on first visit.
  expect: { timeout: 15000 },
  use: { baseURL, browserName: 'chromium' },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4379 --background',
    url: baseURL,
    timeout: 120000,
    reuseExistingServer: true,
    env: { PLAYWRIGHT: '1' },
  },
});
