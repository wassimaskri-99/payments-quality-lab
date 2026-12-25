import { randomBytes } from 'node:crypto';
import { defineConfig } from '@playwright/test';
import { LANE } from '../support/ports';
import { adminAccounts } from './admin-account';

// The checkout front-end in a real browser, on the real chain: Angular -> /api -> payments-api -> WireMock ->
// Mangopay mock that remembers pay-ins (mocks/mangopay) -> Prism.
// Separate from the main configuration: it needs the packages of apps/checkout-web (npm ci --prefix apps/checkout-web).
const mangopay = `http://127.0.0.1:${LANE.mangopay}`;
process.env.PRISM_URL = mangopay; // where the tests send WireMock back to (tests/support/wiremock.ts)
const api = `http://127.0.0.1:${LANE.api}`;
const front = `http://127.0.0.1:${LANE.front}`;
const frontAsAnotherSite = `http://localhost:${LANE.front}`; // the page of Mangopay (127.0.0.1) is then on another site

// payments-api does not serve accounts, sessions, lists and refunds yet: planned-api stands in front of it.
// FRONT_API=real: the browser talks to the real API only. To make the default once PQL-21 to 28 are merged.
const planned = `http://127.0.0.1:${LANE.front + 1}`;
const real = process.env.FRONT_API === 'real';
// one admin with a password of this run, known by the tests (same environment) and by the API (its hash)
process.env.FRONT_ADMIN_PASSWORD ??= randomBytes(24).toString('base64url');
const ADMIN_ACCOUNTS = adminAccounts(process.env.FRONT_ADMIN_PASSWORD);

export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results/front',
  workers: 1, // the tests share the WireMock instance
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../../playwright-report/front' }]],
  use: { baseURL: front, locale: 'fr-FR', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
    { name: 'mobile', use: { browserName: 'chromium', viewport: { width: 360, height: 740 }, colorScheme: 'dark' } },
  ],
  webServer: [
    {
      command: 'npm run mock',
      cwd: '../..',
      port: LANE.prism,
      reuseExistingServer: true,
      env: { PRISM_PORT: String(LANE.prism) },
    },
    {
      command: 'node --import tsx mocks/mangopay/server.ts',
      cwd: '../..',
      port: LANE.mangopay,
      reuseExistingServer: true,
      env: {
        MANGOPAY_MOCK_PORT: String(LANE.mangopay),
        PRISM_PORT: String(LANE.prism),
        HOOK_URL: `${api}/hooks/mangopay`,
      },
    },
    {
      command: 'npm run wiremock',
      cwd: '../..',
      url: `http://127.0.0.1:${LANE.wiremock}/__admin/mappings`,
      reuseExistingServer: true,
      timeout: 90_000,
      env: { PRISM_PORT: String(LANE.mangopay), WIREMOCK_PORT: String(LANE.wiremock) },
    },
    {
      command: 'node --import tsx services/payments-api/src/main/server.ts',
      cwd: '../..',
      url: `${api}/health`,
      reuseExistingServer: !real, // its admin has the password of another run
      env: {
        PORT: String(LANE.api),
        LOG: 'off',
        MANGOPAY_BASE_URL: `http://127.0.0.1:${LANE.wiremock}`,
        PROVIDER_TIMEOUT_MS: '800',
        PROVIDER_BACKOFF_MS: '50',
        IDEMPOTENCY_WAIT_MS: '300', // a second identical call gets 409 while a slow one runs
        PERSISTENCE: 'memory',
        RETURN_URL_ORIGINS: `${front},${frontAsAnotherSite}`, // as in scripts/front.sh: the payer still comes back
        SESSION_COOKIE_SECURE: '0', // no HTTPS here
        ADMIN_ACCOUNTS,
      },
    },
    ...(real
      ? []
      : [
          {
            command: 'node --import tsx tests/front/planned-api/server.ts',
            cwd: '../..',
            port: LANE.front + 1,
            reuseExistingServer: false, // same reason
            env: {
              PORT: String(LANE.front + 1),
              PAYMENTS_API_URL: api,
              MANGOPAY_BASE_URL: `http://127.0.0.1:${LANE.wiremock}`,
              ADMIN_ACCOUNTS,
            },
          },
        ]),
    {
      command: `npm start -- --port ${LANE.front}`,
      cwd: '../../apps/checkout-web',
      url: front,
      reuseExistingServer: true,
      timeout: 120_000,
      env: { PAYMENTS_API_URL: real ? api : planned, NG_CLI_ANALYTICS: 'false' },
    },
  ],
});
