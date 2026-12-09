import { defineConfig } from '@playwright/test';

// Runs against an already running stack (docker compose or `pnpm dev`): set E2E_BASE_URL.
// PLAYWRIGHT_CHROME_PATH lets CI or a dev machine use an installed Chrome instead of downloading one.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  // a dev server compiling pages on first visit plus password hashing can pass 5 s when two workers run
  expect: { timeout: 10_000 },
  fullyParallel: false,
  // every spec drives several browsers against one dev stack; two at once made Phase 3 flaky
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    viewport: { width: 1366, height: 860 },
    launchOptions: process.env.PLAYWRIGHT_CHROME_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROME_PATH, args: ['--no-sandbox'] } : {},
    trace: 'retain-on-failure',
  },
});
