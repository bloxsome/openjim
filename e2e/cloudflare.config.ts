import { randomBytes } from 'node:crypto';
import base from './playwright.config.ts';
import { API, DATABASE_URL, WEB } from './support/env.ts';

// The same tests of the web app against what goes to Cloudflare, in Cloudflare's runtime on this computer. There the API and the web
// app have one address: `pnpm e2e:cloudflare` says so to everything that reads support/env.ts.
const settings = {
  NODE_ENV: 'development',
  DATABASE_URL,
  WEB_ORIGINS: WEB,
  PUBLIC_API_URL: API,
  PUBLIC_WEB_URL: WEB,
  SOURCE_URL: `${API}/health`,
  SECRETS_KEY: randomBytes(32).toString('base64'),
  AUTH_RATE_LIMIT_PER_MINUTE: '100000',
  LOG_LEVEL: 'error',
};

export default {
  ...base,
  // The made-up Square is loaded into the server's own process, which there is none of.
  projects: base.projects!.filter((p) => p.name === 'web').map((p) => ({ ...p, testIgnore: /(square|register)\.spec\.ts$/ })),
  webServer: {
    cwd: `${import.meta.dirname}/../apps/cloudflare`,
    command: `pnpm build:cloudflare && pnpm exec wrangler dev --local --port ${new URL(WEB).port} ${Object.entries(settings).map(([name, value]) => `--var "${name}:${value}"`).join(' ')}`,
    // Answers once the server has brought the database up to date.
    url: `${WEB}/v1/openapi.json`,
    timeout: 300_000,
    env: { WRANGLER_SEND_METRICS: 'false', NEXT_TELEMETRY_DISABLED: '1', OPENJIM_APP_SCHEME: 'irontemple' },
  },
};
