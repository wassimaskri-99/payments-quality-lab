import { randomBytes } from 'node:crypto';
import { defineConfig } from '@playwright/test';
import { HIGH_LIMITS } from './tests/support/limits';
import { LANE } from './tests/support/ports';

// Ports of this lane (tests/support/ports.ts): 3300/3400 by default, all moved by PQL_PORT_OFFSET.
// Never 3000/3100: docker compose publishes its API and worker there, and `reuseExistingServer` would
// silently run the tests against them (no test hooks, no WireMock) instead of the servers started below.
const API_PORT = LANE.api;
const lanePorts = { PRISM_PORT: String(LANE.prism), WIREMOCK_PORT: String(LANE.wiremock) };
const kafkaNames = { KAFKA_TOPIC_PREFIX: LANE.topicPrefix };
const mode = process.env.PROVIDER_MODE ?? 'mock';
const kafka = process.env.KAFKA_BROKERS; // set -> real Kafka (Redpanda) + ledger-worker
// TARGET_URL set -> test an environment that is already running (test / preprod / prod): start nothing
const target = process.env.TARGET_URL;
// A deployed environment gives no session without a password: the tests that need one (an admin, a payer of POST /users) carry
// @test-session and are not for it. TEST_SESSIONS=1 with TARGET_URL: this one was started with it.
const withoutTestSessions = target !== undefined && process.env.TEST_SESSIONS !== '1';
// Pact sends usage statistics to its authors unless told otherwise: the tests talk to nobody outside
process.env.PACT_DO_NOT_TRACK ??= 'true';
// SIGTERM instead of the default SIGKILL: our servers exit cleanly, so c8 can collect their coverage.
// Servers run as one node process each: an npm/tsx wrapper would relay a second SIGTERM and kill the
// server while it is still closing, before it writes its coverage.
const gracefulShutdown = { signal: 'SIGTERM' as const, timeout: 15_000 }; // worker: ~4 s to leave Kafka

// PERSISTENCE=postgres -> a real PostgreSQL in a container (needs Docker) + the project `persistence`
const postgres = process.env.PERSISTENCE === 'postgres' && !target;
if (postgres) {
  // random passwords for this run, inherited by the servers and the test workers
  for (const name of ['POSTGRES', 'PAYMENTS_MIGRATOR', 'PAYMENTS_APP', 'LEDGER_MIGRATOR', 'LEDGER_APP']) {
    process.env[`${name}_PASSWORD`] ??= randomBytes(24).toString('hex');
  }
}

const storageEnv = (passwordVariable: string): Record<string, string> =>
  postgres
    ? { PERSISTENCE: 'postgres', DB_PORT: String(LANE.postgres), DB_PASSWORD: process.env[passwordVariable] ?? '' }
    : { PERSISTENCE: 'memory' };

// mock mode: tests -> payments-api -> WireMock (fault injection, :4020+offset) -> Prism (Mangopay mock, :4010+offset)
export default defineConfig({
  testDir: 'tests',
  ...(withoutTestSessions ? { grepInvert: /@test-session/ } : {}),
  globalSetup: './tests/support/global-setup.ts',
  globalTeardown: './tests/support/global-teardown.ts',
  workers: 1, // tests share the WireMock instance (stubs + request journal)
  reporter: [['list'], ['html', { open: 'never' }]],
  // with its last "/", an address under a path keeps this path (https://demo.example.com/api)
  use: { baseURL: target?.replace(/\/*$/, '/') ?? `http://127.0.0.1:${API_PORT}` },
  projects: [
    { name: 'unit', testDir: 'tests/unit' },
    // the guards of the architecture: the rules of dependency-cruiser and ESLint catch what they forbid
    { name: 'architecture', testDir: 'tests/architecture' },
    { name: 'smoke', testDir: 'tests/smoke' },
    { name: 'api', testDir: 'tests/integration/api' },
    { name: 'resilience', testDir: 'tests/integration/resilience' },
    { name: 'events', testDir: 'tests/integration/events' },
    ...(postgres ? [{ name: 'persistence', testDir: 'tests/persistence' }] : []),
    { name: 'e2e', testDir: 'tests/e2e' },
    ...(postgres && kafka ? [{ name: 'e2e-persistence', testDir: 'tests/e2e-persistence' }] : []),
    { name: 'contract-consumer', testDir: 'tests/contract/consumer' },
    // the provider verifies the contract the consumer tests just wrote
    { name: 'contract-provider', testDir: 'tests/contract/provider', dependencies: ['contract-consumer'] },
  ],
  webServer: target
    ? []
    : [
        ...(mode === 'mock'
          ? [
              { command: 'npm run mock', port: LANE.prism, reuseExistingServer: true, timeout: 60_000, env: lanePorts },
              {
                command: 'npm run wiremock',
                url: `http://127.0.0.1:${LANE.wiremock}/__admin/mappings`,
                env: lanePorts,
                reuseExistingServer: true,
                timeout: 90_000,
              },
            ]
          : []),
        ...(postgres
          ? [
              {
                command: 'node --import tsx tests/support/postgres-server.ts',
                url: `http://127.0.0.1:${LANE.postgresControl}`,
                reuseExistingServer: false, // its passwords are those of another run
                timeout: 120_000,
                gracefulShutdown,
              },
            ]
          : []),
        ...(kafka
          ? [
              {
                command: 'node --import tsx services/ledger-worker/src/main/worker.ts',
                url: `http://127.0.0.1:${LANE.worker}/health`,
                reuseExistingServer: true,
                timeout: 90_000,
                gracefulShutdown,
                env: {
                  KAFKA_BROKERS: kafka,
                  WORKER_PORT: String(LANE.worker),
                  ...kafkaNames,
                  ...storageEnv('LEDGER_APP_PASSWORD'),
                },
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
            ...(mode === 'mock' ? { MANGOPAY_BASE_URL: `http://127.0.0.1:${LANE.wiremock}` } : {}),
            PROVIDER_TIMEOUT_MS: '800',
            PROVIDER_MAX_ATTEMPTS: '3',
            PROVIDER_BACKOFF_MS: '50',
            TEST_HOOKS: '1',
            TEST_SESSIONS: '1',
            ...HIGH_LIMITS,
            ...storageEnv('PAYMENTS_APP_PASSWORD'),
            ...(kafka ? { KAFKA_BROKERS: kafka, ...kafkaNames, LEDGER_URL: `http://127.0.0.1:${LANE.worker}` } : {}),
          },
        },
      ],
});
