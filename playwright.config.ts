import { defineConfig, devices } from '@playwright/test';

/**
 * Browser E2E config for SubsTracker v4.
 *
 * Runs against a real `wrangler dev` worker on 127.0.0.1:8788 serving the built
 * ./dist SPA plus the real API and a fresh local D1 database (`.wrangler/e2e-<port>`).
 *
 * Browser selection:
 * - Local (non-CI): uses installed Google Chrome (`channel: 'chrome'`) because
 *   the Playwright browser cache may not match the pinned @playwright/test version.
 * - CI: uses Playwright's bundled Chromium (install with `npx playwright install --with-deps chromium`).
 * - Override either with `PW_CHANNEL=chrome|chromium|msedge`.
 */
const isCI = Boolean(process.env.CI);
const port = Number(process.env.E2E_PORT || 8788);
const baseURL = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const explicitChannel = process.env.PW_CHANNEL?.trim();
const channel = explicitChannel || (isCI ? undefined : 'chrome');

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
  outputDir: 'test-results',
  use: {
    baseURL,
    ...(channel ? { channel } : {}),
    locale: 'en-US',
    colorScheme: 'dark',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: {
    command: 'npm run e2e:server',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      E2E_PORT: String(port),
      E2E_SKIP_BUILD: process.env.E2E_SKIP_BUILD ?? '0',
      E2E_LOG_LEVEL: process.env.E2E_LOG_LEVEL ?? 'warn',
    },
  },
});
