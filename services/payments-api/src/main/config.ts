// main/: the only place that reads process.env. Everything is validated once, at start-up.
import { ReturnOrigin } from '../domain/payin/value-objects.js';
import { type AccountsConfig, accountsConfig } from './accounts-config.js';
import { type Env, int, url } from './env.js';
import { type HttpConfig, httpConfig } from './http-config.js';
import {
  type DatabaseConfig,
  databaseConfig,
  type IdempotencyConfig,
  idempotencyConfig,
  type OutboxConfig,
  outboxConfig,
} from './persistence-config.js';

export type ProviderMode = 'mock' | 'sandbox';

export interface AppConfig {
  readonly port: number;
  readonly host: string;
  readonly logging: boolean;
  readonly http: HttpConfig;
  /** Stop: time left to the running requests, then their connections are cut. */
  readonly shutdownRequestsTimeoutMs: number;
  readonly testHooks: boolean;
  /** Sessions without a password for the tests, also of an admin: never on an environment that others can reach. */
  readonly testSessions: boolean;
  readonly provider: ProviderConfig;
  /** undefined = a payer may be sent back to any site */
  readonly returnOrigins: readonly ReturnOrigin[] | undefined;
  readonly kafka: KafkaConfig | undefined;
  /** undefined = PERSISTENCE=memory */
  readonly database: DatabaseConfig | undefined;
  readonly idempotency: IdempotencyConfig;
  readonly outbox: OutboxConfig;
  readonly accounts: AccountsConfig;
  /** false = POST /admin/payins/{id}/refunds answers 403; the refunds already made still get their result. */
  readonly refundsEnabled: boolean;
  /** Where ledger-view answers; undefined = the dashboard has nothing to compare with. */
  readonly ledgerUrl: string | undefined;
  /** Pause between two reads at Mangopay of the pay-ins without a result. */
  readonly payinReconcileIntervalMs: number;
  /** undefined = no metrics. */
  readonly metricsPort: number | undefined;
}

/** Port of GET /metrics, inside only. */
function metricsPort(env: Env, port: number): number | undefined {
  if (!env['METRICS_PORT']) return undefined;
  const metrics = int(env, 'METRICS_PORT', 0, 1, 65_535);
  if (metrics === port)
    throw new Error(`METRICS_PORT must not be PORT (${port}): the metrics are never on the public port`);
  return metrics;
}

export interface ProviderConfig {
  readonly mode: ProviderMode;
  readonly baseUrl: string;
  readonly clientId: string;
  readonly apiKey: string;
  /** undefined = pay-ins cannot be created (they answer 502) */
  readonly walletId: string | undefined;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly backoffMs: number;
  readonly retryAfterMaxMs: number;
}

export interface KafkaConfig {
  readonly brokers: readonly string[];
  readonly topic: string;
  readonly publishTimeoutMs: number;
}

/** Not required: without it the API still registers payers. */
const walletId = (env: Env, mode: ProviderMode): string | undefined =>
  env['MANGOPAY_PLATFORM_WALLET_ID'] || (mode === 'mock' ? 'wlt_m_platform' : undefined);

function providerConfig(env: Env): ProviderConfig {
  const mode = env['PROVIDER_MODE'] ?? 'mock';
  if (mode !== 'mock' && mode !== 'sandbox') throw new Error(`PROVIDER_MODE must be mock or sandbox, got "${mode}"`);
  const clientId = env['MANGOPAY_CLIENT_ID'];
  const apiKey = env['MANGOPAY_API_KEY'];
  if (mode === 'sandbox' && (!clientId || !apiKey)) {
    throw new Error('Sandbox mode needs MANGOPAY_CLIENT_ID and MANGOPAY_API_KEY in .env');
  }
  const defaultUrl = mode === 'mock' ? 'http://127.0.0.1:4010' : 'https://api.sandbox.mangopay.com';
  return {
    mode,
    baseUrl: url(env, 'MANGOPAY_BASE_URL', defaultUrl),
    clientId: clientId ?? 'mock-client',
    apiKey: apiKey ?? 'mock-key',
    walletId: walletId(env, mode),
    timeoutMs: int(env, 'PROVIDER_TIMEOUT_MS', 3000, 50, 60_000),
    maxAttempts: int(env, 'PROVIDER_MAX_ATTEMPTS', 3, 1, 10),
    backoffMs: int(env, 'PROVIDER_BACKOFF_MS', 100, 0, 10_000),
    retryAfterMaxMs: int(env, 'PROVIDER_RETRY_AFTER_MAX_MS', 2000, 0, 60_000),
  };
}

// Kafka topic names allow [a-zA-Z0-9._-]; 40 characters leave room for the topic and its ".dlq" (max 249)
const TOPIC_PREFIX = /^[a-zA-Z0-9._-]{0,40}$/;

/** KAFKA_TOPIC_PREFIX: two runs sharing one broker (parallel lanes, see docs/parallel) never read each other's events. */
function topicPrefix(env: Env): string {
  const prefix = env['KAFKA_TOPIC_PREFIX'] ?? '';
  if (!TOPIC_PREFIX.test(prefix)) {
    throw new Error(`KAFKA_TOPIC_PREFIX must match ${TOPIC_PREFIX.source}, got "${prefix}"`);
  }
  return prefix;
}

function kafkaConfig(env: Env): KafkaConfig | undefined {
  const brokers = (env['KAFKA_BROKERS'] ?? '')
    .split(',')
    .map(b => b.trim())
    .filter(Boolean);
  if (brokers.length === 0) return undefined;
  return {
    brokers,
    topic: topicPrefix(env) + (env['KAFKA_TOPIC'] ?? 'payments.events'),
    publishTimeoutMs: int(env, 'KAFKA_PUBLISH_TIMEOUT_MS', 1500, 100, 30_000),
  };
}

/** One wrong entry stops the start: dropped in silence, it would change the protection without telling anyone. */
function returnOrigins(env: Env): readonly ReturnOrigin[] | undefined {
  const list = env['RETURN_URL_ORIGINS'];
  if (!list) return undefined;
  return list.split(',').map(item => {
    const entry = item.trim();
    try {
      return ReturnOrigin.parse(entry);
    } catch {
      throw new Error(
        `RETURN_URL_ORIGINS must be comma-separated origins like https://shop.example.com, got "${entry}"`,
      );
    }
  });
}

export function loadConfig(env: Env = process.env): AppConfig {
  const provider = providerConfig(env);
  const kafka = kafkaConfig(env);
  const outbox = outboxConfig(env);
  const port = int(env, 'PORT', 3000, 1, 65_535);
  return {
    port,
    host: env['HOST'] ?? '127.0.0.1',
    logging: env['LOG'] !== 'off',
    http: httpConfig(env),
    shutdownRequestsTimeoutMs: int(env, 'SHUTDOWN_REQUESTS_TIMEOUT_MS', 80_000, 100, 600_000),
    testHooks: env['TEST_HOOKS'] === '1',
    testSessions: env['TEST_HOOKS'] === '1' && env['TEST_SESSIONS'] === '1',
    provider,
    returnOrigins: returnOrigins(env),
    kafka,
    database: databaseConfig(env, outbox.batchSize * (kafka?.publishTimeoutMs ?? 0)),
    idempotency: idempotencyConfig(env, provider),
    outbox,
    accounts: accountsConfig(env),
    refundsEnabled: int(env, 'REFUNDS_ENABLED', 1, 0, 1) === 1,
    ledgerUrl: env['LEDGER_URL'] ? url(env, 'LEDGER_URL', '') : undefined,
    payinReconcileIntervalMs: int(env, 'PAYIN_RECONCILE_INTERVAL_MS', 300_000, 100, 86_400_000),
    metricsPort: metricsPort(env, port),
  };
}
