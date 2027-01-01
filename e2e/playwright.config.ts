import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';
import { API, API_PORT, DATABASE_URL, MOBILE, WEB, WEB_PORT } from './support/env.ts';
import { ZONE } from './support/time.ts';

const ci = !!process.env.CI;
const turbo = 'pnpm turbo run --output-logs=errors-only';
const root = import.meta.dirname + '/..';
/** What the builds read. The same for all three servers, so that the build of one is found again by the others. */
const settings = { API_URL: API, EXPO_PUBLIC_API_URL: MOBILE, OPENJIM_APP_SCHEME: 'irontemple', NEXT_TELEMETRY_DISABLED: '1', CI: '1' };

export default defineConfig({
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: Number(process.env.E2E_WORKERS || 2),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: ci ? [['github'], ['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    locale: 'en-US',
    timezoneId: ZONE,
    screenshot: 'only-on-failure',
    trace: ci ? 'on-first-retry' : 'off',
  },
  projects: [
    { name: 'web', testDir: 'web', use: { baseURL: WEB, viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] } },
    { name: 'mobile', testDir: 'mobile', use: { ...devices['Pixel 7'], baseURL: MOBILE } },
  ],
  // Each builds what it serves first (turbo skips what has not changed), so the tests never run against an old build.
  // They start one after the other, so the first builds for all of them: side by side that takes half the time.
  webServer: [
    {
      name: 'api',
      cwd: root,
      command: `${turbo} build export:web --filter=@openjim/server --filter=@openjim/web --filter=@openjim/mobile && node --import ./e2e/support/square-server.ts apps/server/dist/main.js`,
      url: `${API}/health`,
      timeout: 300_000,
      env: {
        ...settings,
        NODE_ENV: 'development',
        DATABASE_URL,
        PORT: String(API_PORT),
        WEB_ORIGINS: `${WEB},${MOBILE}`,
        PUBLIC_API_URL: API,
        PUBLIC_WEB_URL: WEB,
        // Something that answers without leaving this machine.
        SOURCE_URL: `${API}/health`,
        SECRETS_KEY: randomBytes(32).toString('base64'),
        AUTH_RATE_LIMIT_PER_MINUTE: '100000',
        LOG_LEVEL: 'error',
      },
      stdout: 'pipe',
    },
    {
      name: 'web',
      cwd: root,
      command: `${turbo} build --filter=@openjim/web && cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/ && node apps/web/.next/standalone/apps/web/server.js`,
      url: `${WEB}/login`,
      timeout: 300_000,
      env: { ...settings, PORT: String(WEB_PORT), HOSTNAME: '0.0.0.0' },
    },
    {
      name: 'mobile',
      cwd: root,
      command: `${turbo} export:web --filter=@openjim/mobile && pnpm exec tsx e2e/support/mobile-server.ts`,
      url: MOBILE,
      timeout: 300_000,
      env: settings,
    },
  ],
});
