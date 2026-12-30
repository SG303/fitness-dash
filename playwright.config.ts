import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const E2E_TEMP_DIR = process.env.E2E_TEMP_DIR || join(tmpdir(), 'fitness-dash-e2e-state');

/**
 * End-to-end tests against the built app. `vite preview` serves dist/ and runs
 * the real log service handler on a temporary copy of sample-data, like
 * Caddy and the log container do in production.
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    ...devices['Pixel 7'],
    timezoneId: 'Europe/Zurich',
    locale: 'de-CH',
  },
  webServer: {
    command: 'npm run build && npx vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      E2E_TEMP_DIR,
      AUTH_REQUIRED: 'true',
    },
  },
});
