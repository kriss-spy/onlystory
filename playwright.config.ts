import { defineConfig } from '@playwright/test';
import { localPort } from './scripts/local-environment.mjs';

const baseURL = `http://127.0.0.1:${localPort}`;

export default defineConfig({
  testDir: './tests',
  testIgnore: '**/pwa/**',
  fullyParallel: true,
  workers: 3,
  use: {
    baseURL,
    channel: process.env.CI ? undefined : 'chrome',
    viewport: { width: 1365, height: 900 },
    // Thousands of catalog rows make per-action DOM snapshots intrusive.
    // Keep action and screenshot traces; failures also capture the DOM.
    trace: { mode: 'retain-on-failure', snapshots: false },
    // Production service-worker behavior has its own suite and origin.
    serviceWorkers: 'block',
  },
  webServer: {
    // With an explicit candidate, the server snapshots that directory. A
    // second build in dist would be unused and could overwrite another run.
    command:
      process.env.ONLYSTORY_BROWSER_DIST ||
      process.env.ONLYSTORY_SKIP_BROWSER_BUILD === '1'
        ? 'node scripts/browser-test-server.mjs'
        : 'node scripts/setup-live2d.mjs && npx vite build --mode browser-test && node scripts/browser-test-server.mjs',
    timeout: 120000,
    url: baseURL,
    reuseExistingServer: false,
    // Let the server remove its own temporary snapshot before Playwright exits.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
