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
const LEASE_MARGIN_MS = 5_000; // saving the payer and the response, after the last provider answer

/** PERSISTENCE=memory (undefined: nothing to connect to) or postgres. */
export function databaseConfig(env: Env): DatabaseConfig | undefined {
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
    poolMax: int(env, 'DB_POOL_MAX', 10, 1, 100),
    connectTimeoutMs: int(env, 'DB_CONNECT_TIMEOUT_MS', 2000, 50, 30_000),
    queryTimeoutMs: int(env, 'DB_QUERY_TIMEOUT_MS', 2000, 50, 30_000),
  };
}

/** Longest time one use case can spend calling Mangopay: token, then the call, each with all its retries. */
export function providerBudgetMs(p: ProviderTimings): number {
  const backoffs = p.backoffMs * (2 ** (p.maxAttempts - 1) - 1);
  return 2 * (p.maxAttempts * p.timeoutMs + backoffs);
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
