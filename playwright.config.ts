import { defineConfig } from '@playwright/test';

// 3300, not 3000: docker compose publishes its API on 3000, and `reuseExistingServer` would silently
// run the tests against it (no test hooks, no WireMock) instead of the API started below
const API_PORT = Number(process.env.PORT ?? 3300);
const mode = process.env.PROVIDER_MODE ?? 'mock';
const kafka = process.env.KAFKA_BROKERS; // set -> real Kafka (Redpanda) + ledger-worker
// TARGET_URL set -> test an environment that is already running (test / preprod / prod): start nothing
const target = process.env.TARGET_URL;
// SIGTERM instead of the default SIGKILL: our servers exit cleanly, so c8 can collect their coverage.
// Servers run as one node process each: an npm/tsx wrapper would relay a second SIGTERM and kill the
// server while it is still closing, before it writes its coverage.
const gracefulShutdown = { signal: 'SIGTERM' as const, timeout: 15_000 }; // worker: ~4 s to leave Kafka

// mock mode: tests -> payments-api -> WireMock (fault injection, :4020) -> Prism (Mangopay mock, :4010)
export default defineConfig({
  testDir: 'tests',
  globalSetup: './tests/support/global-setup.ts',
  workers: 1, // tests share the WireMock instance (stubs + request journal)
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: target ?? `http://127.0.0.1:${API_PORT}` },
  projects: [
    { name: 'unit', testDir: 'tests/unit' },
    { name: 'smoke', testDir: 'tests/smoke' },
    { name: 'api', testDir: 'tests/integration/api' },
    { name: 'resilience', testDir: 'tests/integration/resilience' },
    { name: 'events', testDir: 'tests/integration/events' },
    { name: 'e2e', testDir: 'tests/e2e' },
    { name: 'contract-consumer', testDir: 'tests/contract/consumer' },
    // the provider verifies the contract the consumer tests just wrote
    { name: 'contract-provider', testDir: 'tests/contract/provider', dependencies: ['contract-consumer'] },
  ],
  webServer: target
    ? []
    : [
        ...(mode === 'mock'
          ? [
              { command: 'npm run mock', port: 4010, reuseExistingServer: true, timeout: 60_000 },
              {
                command: 'npm run wiremock',
                url: 'http://127.0.0.1:4020/__admin/mappings',
                reuseExistingServer: true,
                timeout: 90_000,
              },
            ]
          : []),
        ...(kafka
          ? [
              {
                command: 'node --import tsx services/ledger-worker/src/main/worker.ts',
                url: 'http://127.0.0.1:3100/health',
                reuseExistingServer: true,
                timeout: 90_000,
                gracefulShutdown,
              },
            ]
          : []),
        {
          command: 'node --import tsx services/payments-api/src/main/server.ts',
          url: `http://127.0.0.1:${API_PORT}/health`,
          reuseExistingServer: true,
          timeout: 60_000,
          gracefulShutdown,
          env: {
            PORT: String(API_PORT),
            LOG: 'off',
            PROVIDER_MODE: mode,
            ...(mode === 'mock' ? { MANGOPAY_BASE_URL: 'http://127.0.0.1:4020' } : {}),
            PROVIDER_TIMEOUT_MS: '800',
            PROVIDER_MAX_ATTEMPTS: '3',
            PROVIDER_BACKOFF_MS: '50',
            TEST_HOOKS: '1',
            ...(kafka ? { KAFKA_BROKERS: kafka } : {}),
          },
        },
      ],
});
