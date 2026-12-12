import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: { name: 'task-tracker-application', compatibilityDate: '2026-09-23' },
});
