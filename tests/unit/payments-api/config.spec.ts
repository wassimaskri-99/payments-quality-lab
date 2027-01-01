import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { loadConfig } from '@payments-api/main/config';

test.describe('main/config (unit)', () => {
  test('defaults: mock provider, no Kafka, port 3000', () => {
    const cfg = loadConfig({});
    expect(cfg.port).toBe(3000);
    expect(cfg.provider.mode).toBe('mock');
    expect(cfg.kafka).toBeUndefined();
    expect(cfg.ledgerUrl).toBeUndefined();
    expect(loadConfig({ LEDGER_URL: '' }).ledgerUrl).toBeUndefined(); // docker compose passes it empty
    expect(loadConfig({ LEDGER_URL: 'http://127.0.0.1:3100/' }).ledgerUrl).toBe('http://127.0.0.1:3100');
    expect(cfg.testHooks).toBe(false);
  });

  test('METRICS_PORT: no metrics by default, and never on the public port', () => {
    expect(loadConfig({}).metricsPort).toBeUndefined();
    expect(loadConfig({ METRICS_PORT: '' }).metricsPort).toBeUndefined(); // docker compose passes it empty
    expect(loadConfig({ METRICS_PORT: '9464' }).metricsPort).toBe(9464);
    expect(() => loadConfig({ METRICS_PORT: '3000' })).toThrow('METRICS_PORT must not be PORT (3000)');
  });

  test('sandbox without keys fails fast', () => {
    expect(() => loadConfig({ PROVIDER_MODE: 'sandbox' })).toThrow(/MANGOPAY_CLIENT_ID and MANGOPAY_API_KEY/);
  });

  for (const [name, value] of [
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['PROVIDER_TIMEOUT_MS', '-1'],
    ['PROVIDER_MAX_ATTEMPTS', '1.5'],
    ['SHUTDOWN_REQUESTS_TIMEOUT_MS', '99'],
    ['SHUTDOWN_REQUESTS_TIMEOUT_MS', '600001'],
    ['PAYIN_RECONCILE_INTERVAL_MS', '99'],
    ['PAYIN_RECONCILE_INTERVAL_MS', '86400001'],
    ['PROVIDER_RETRY_AFTER_MAX_MS', '-1'],
    ['PROVIDER_RETRY_AFTER_MAX_MS', '60001'],
    ['MANGOPAY_BASE_URL', 'not a url'],
    ['LEDGER_URL', 'not a url'],
    ['METRICS_PORT', '0'],
    ['METRICS_PORT', '65536'],
    ['PROVIDER_MODE', 'prod'],
    ['REFUNDS_ENABLED', 'yes'],
    ['REFUNDS_ENABLED', '2'],
  ] as const) {
    test(`refuses ${name}=${value} at start-up`, () => {
      expect(() => loadConfig({ [name]: value })).toThrow(new RegExp(name));
    });
  }

  for (const [value, enabled] of [
    [undefined, true],
    ['', true], // docker compose passes it empty
    ['1', true],
    ['0', false],
  ] as const) {
    test(`REFUNDS_ENABLED=${value}: refunds ${enabled ? 'open' : 'closed'}`, () => {
      expect(loadConfig({ REFUNDS_ENABLED: value }).refundsEnabled).toBe(enabled);
    });
  }

  for (const name of ['test', 'preprod', 'prod']) {
    test(`${name}: no refund while its storage is lost at each restart`, () => {
      const env = readFileSync(`config/env/${name}.env`, 'utf8');
      const value = (key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(env)?.[1];
      expect(value('PERSISTENCE') === 'postgres' || value('REFUNDS_ENABLED') === '0').toBe(true);
    });
  }

  test('KAFKA_TOPIC_PREFIX isolates the topic of a parallel run', () => {
    expect(loadConfig({ KAFKA_BROKERS: 'a:9092' }).kafka?.topic).toBe('payments.events');
    expect(loadConfig({ KAFKA_BROKERS: 'a:9092', KAFKA_TOPIC_PREFIX: 'lane1.' }).kafka?.topic).toBe(
      'lane1.payments.events',
    );
  });

  for (const prefix of ['lane 1.', 'lane/1.', 'é.', 'x'.repeat(41)]) {
    test(`refuses KAFKA_TOPIC_PREFIX="${prefix.slice(0, 12)}" (not a legal Kafka topic part)`, () => {
      expect(() => loadConfig({ KAFKA_BROKERS: 'a:9092', KAFKA_TOPIC_PREFIX: prefix })).toThrow(/KAFKA_TOPIC_PREFIX/);
    });
  }

  test('KAFKA_BROKERS is trimmed and enables Kafka', () => {
    expect(loadConfig({ KAFKA_BROKERS: ' a:9092 , b:9092 ,' }).kafka?.brokers).toEqual(['a:9092', 'b:9092']);
  });

  test('RETURN_URL_ORIGINS: every origin by default, otherwise the list, trimmed and normalised', () => {
    expect(loadConfig({}).returnOrigins).toBeUndefined();
    expect(loadConfig({ RETURN_URL_ORIGINS: '' }).returnOrigins).toBeUndefined(); // docker compose passes it empty
    const RETURN_URL_ORIGINS = 'http://localhost:5173 , https://Shop.example.com:443/';
    expect(loadConfig({ RETURN_URL_ORIGINS }).returnOrigins).toEqual([
      'http://localhost:5173',
      'https://shop.example.com',
    ]);
  });

  // an entry dropped in silence would leave the operator with another protection than the one written
  for (const [value, entry] of [
    ['shop.example.com', 'shop.example.com'],
    ['http://localhost:5173,https://shop.example.com/retour', 'https://shop.example.com/retour'],
    ['https://*.example.com', 'https://*.example.com'],
    ['http://localhost:5173,', ''],
    [' ', ''],
  ] as const) {
    test(`refuses RETURN_URL_ORIGINS="${value}" at start-up, and says which entry`, () => {
      expect(() => loadConfig({ RETURN_URL_ORIGINS: value })).toThrow(
        `RETURN_URL_ORIGINS must be comma-separated origins like https://shop.example.com, got "${entry}"`,
      );
    });
  }

  test.describe('persistence', () => {
    const postgres = { PERSISTENCE: 'postgres', DB_PASSWORD: 'p' };

    test('memory by default: no database', () => {
      expect(loadConfig({}).database).toBeUndefined();
    });

    test('postgres: role app on the local payments database, bounded pool and timeouts', () => {
      expect(loadConfig(postgres).database).toEqual({
        host: '127.0.0.1',
        port: 5432,
        database: 'payments',
        user: 'payments_app',
        password: 'p',
        poolMax: 10,
        connectTimeoutMs: 2000,
        queryTimeoutMs: 2000,
        idleTransactionTimeoutMs: 10_000,
      });
    });

    for (const [name, value] of [
      ['PERSISTENCE', 'mysql'],
      ['DB_PASSWORD', ''],
      ['DB_PORT', '0'],
      ['DB_POOL_MAX', '1'],
      ['DB_QUERY_TIMEOUT_MS', '1'],
      ['IDEMPOTENCY_TTL_HOURS', '0'],
      ['IDEMPOTENCY_WAIT_MS', '-1'],
      ['OUTBOX_POLL_INTERVAL_MS', '9'],
      ['OUTBOX_BATCH_SIZE', '0'],
      ['WEBHOOK_RETENTION_DAYS', '3'],
    ] as const) {
      test(`refuses ${name}="${value}" at start-up`, () => {
        expect(() => loadConfig({ ...postgres, [name]: value })).toThrow(new RegExp(name));
      });
    }

    test('a relay transaction may last a whole batch of slow publications: 20 x 1500 ms + 10 s', () => {
      const cfg = loadConfig({ ...postgres, KAFKA_BROKERS: 'a:9092' });
      expect(cfg.outbox).toEqual({ pollIntervalMs: 200, batchSize: 20, retentionDays: 30 });
      expect(cfg.database?.idleTransactionTimeoutMs).toBe(40_000);
    });

    test('an invalid setting never prints the password', () => {
      expect(() => loadConfig({ ...postgres, DB_PASSWORD: 'top-secret', DB_PORT: 'x' })).toThrow(/^(?!.*top-secret)/);
    });

    test('the lease outlives the slowest provider call: 5 calls x (3 x 3000 ms + 2 waits of 2 s) + 5 s', () => {
      expect(loadConfig({}).idempotency).toEqual({
        leaseMs: 70_000,
        ttlMs: 86_400_000,
        waitMs: 10_000,
        purgeIntervalMs: 3_600_000,
      });
    });

    for (const [label, env, leaseMs] of [
      ['Retry-After ignored: 100 + 200 ms', { PROVIDER_RETRY_AFTER_MAX_MS: '0' }, 51_500],
      ['a longer Retry-After accepted: 2 x 10 s', { PROVIDER_RETRY_AFTER_MAX_MS: '10000' }, 150_000],
      ['a backoff longer than Retry-After: 2 + 3 s', { PROVIDER_BACKOFF_MS: '1500' }, 75_000],
      ['a single attempt: no wait', { PROVIDER_MAX_ATTEMPTS: '1' }, 20_000],
    ] as const) {
      test(`the lease counts the longest possible waits; ${label}`, () => {
        expect(loadConfig(env).idempotency.leaseMs).toBe(leaseMs);
      });
    }

    test('a lease as long as the life of the key is refused (the key would expire while its request runs)', () => {
      const hour = { IDEMPOTENCY_TTL_HOURS: '1' };
      expect(loadConfig({ ...hour, IDEMPOTENCY_LEASE_MS: '3599999' }).idempotency.leaseMs).toBe(3_599_999);
      expect(() => loadConfig({ ...hour, IDEMPOTENCY_LEASE_MS: '3600000' })).toThrow('IDEMPOTENCY_TTL_HOURS');
    });

    test('a lease shorter than the slowest provider call is refused (two calls could run for one key)', () => {
      expect(loadConfig({ IDEMPOTENCY_LEASE_MS: '65000' }).idempotency.leaseMs).toBe(65_000);
      expect(() => loadConfig({ IDEMPOTENCY_LEASE_MS: '64999' })).toThrow(/IDEMPOTENCY_LEASE_MS/);
    });
  });
});
