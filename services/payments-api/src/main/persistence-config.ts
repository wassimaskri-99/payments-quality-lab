import { type Env, int } from './env.js';

export interface DatabaseConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly poolMax: number;
  readonly connectTimeoutMs: number;
  readonly queryTimeoutMs: number;
  readonly idleTransactionTimeoutMs: number;
}

export interface OutboxConfig {
  readonly pollIntervalMs: number;
  readonly batchSize: number;
  /** Life of webhook receipts and published events. */
  readonly retentionDays: number;
}

export interface IdempotencyConfig {
  readonly leaseMs: number;
  readonly ttlMs: number;
  readonly waitMs: number;
  readonly purgeIntervalMs: number;
}

/** The part of the provider settings that bounds the duration of a call. */
interface ProviderTimings {
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly backoffMs: number;
}

const HOUR_MS = 3_600_000;
const IDLE_MARGIN_MS = 10_000;
const LEASE_MARGIN_MS = 5_000; // saving the payer and the response, after the last provider answer

/** Mangopay retries a notification for 3 days: receipts must outlive that, or a late retry is published again. */
export const outboxConfig = (env: Env): OutboxConfig => ({
  pollIntervalMs: int(env, 'OUTBOX_POLL_INTERVAL_MS', 200, 10, 60_000),
  batchSize: int(env, 'OUTBOX_BATCH_SIZE', 20, 1, 100),
  retentionDays: int(env, 'WEBHOOK_RETENTION_DAYS', 30, 4, 365),
});

/**
 * PERSISTENCE=memory (undefined: nothing to connect to) or postgres.
 * `longestBatchMs`: how long the relay can publish inside one transaction.
 */
export function databaseConfig(env: Env, longestBatchMs: number): DatabaseConfig | undefined {
  const persistence = env['PERSISTENCE'] ?? 'memory';
  if (persistence === 'memory') return undefined;
  if (persistence !== 'postgres') throw new Error(`PERSISTENCE must be memory or postgres, got "${persistence}"`);
  const password = env['DB_PASSWORD'];
  if (!password) throw new Error('PERSISTENCE=postgres needs DB_PASSWORD (role app, see .env.example)');
  return {
    host: env['DB_HOST'] ?? '127.0.0.1',
    port: int(env, 'DB_PORT', 5432, 1, 65_535),
    database: env['DB_NAME'] ?? 'payments',
    user: env['DB_USER'] ?? 'payments_app',
    password,
    // the relay keeps one connection while it publishes: the requests need another one
    poolMax: int(env, 'DB_POOL_MAX', 10, 2, 100),
    connectTimeoutMs: int(env, 'DB_CONNECT_TIMEOUT_MS', 2000, 50, 30_000),
    queryTimeoutMs: int(env, 'DB_QUERY_TIMEOUT_MS', 2000, 50, 30_000),
    idleTransactionTimeoutMs: longestBatchMs + IDLE_MARGIN_MS,
  };
}

/**
 * At worst: token, the call (its last attempt gets 401), new token, the call again (409), the lookup of its original
 * answer (mangopay-client.ts).
 */
const CALLS_PER_USE_CASE = 5;

/** Longest time one use case can spend calling Mangopay: every call with all its retries. */
export function providerBudgetMs(p: ProviderTimings): number {
  const backoffs = p.backoffMs * (2 ** (p.maxAttempts - 1) - 1);
  return CALLS_PER_USE_CASE * (p.maxAttempts * p.timeoutMs + backoffs);
}

/** The lease must outlive the slowest provider call, or two calls could run for the same key. */
export function idempotencyConfig(env: Env, provider: ProviderTimings): IdempotencyConfig {
  const budget = providerBudgetMs(provider);
  const leaseMs = int(env, 'IDEMPOTENCY_LEASE_MS', budget + LEASE_MARGIN_MS, budget, 24 * HOUR_MS);
  const ttlMs = int(env, 'IDEMPOTENCY_TTL_HOURS', 24, 1, 720) * HOUR_MS;
  if (ttlMs <= leaseMs) throw new Error('IDEMPOTENCY_TTL_HOURS must be longer than IDEMPOTENCY_LEASE_MS');
  return {
    leaseMs,
    ttlMs,
    waitMs: int(env, 'IDEMPOTENCY_WAIT_MS', 10_000, 0, 60_000),
    purgeIntervalMs: int(env, 'IDEMPOTENCY_PURGE_INTERVAL_MS', HOUR_MS, 100, 24 * HOUR_MS),
  };
}
