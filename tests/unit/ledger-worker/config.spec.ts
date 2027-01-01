import { test, expect } from '@playwright/test';
import { loadWorkerConfig } from '@ledger-worker/main/config';

test.describe('ledger-worker main/config (unit)', () => {
  test('defaults: local broker, payments.events, group ledger-worker, port 3100', () => {
    expect(loadWorkerConfig({})).toEqual({
      kafka: { brokers: ['localhost:9092'], topic: 'payments.events', group: 'ledger-worker' },
      port: 3100,
      metricsPort: undefined,
      host: '127.0.0.1',
      database: undefined,
    });
  });

  test('postgres: role ledger_app on the local ledger database', () => {
    expect(loadWorkerConfig({ PERSISTENCE: 'postgres', DB_PASSWORD: 'p' }).database).toEqual({
      host: '127.0.0.1',
      port: 5432,
      database: 'ledger',
      user: 'ledger_app',
      password: 'p',
      timeoutMs: 2000,
    });
  });

  for (const [name, value] of [
    ['PERSISTENCE', 'mysql'],
    ['DB_PASSWORD', ''],
    ['DB_PORT', '0'],
    ['DB_QUERY_TIMEOUT_MS', '1'],
  ] as const) {
    test(`postgres: refuses ${name}="${value}" at start-up, without the password`, () => {
      const env = { PERSISTENCE: 'postgres', DB_PASSWORD: 'top-secret', [name]: value };
      expect(() => loadWorkerConfig(env)).toThrow(new RegExp(`^(?!.*top-secret).*${name}`));
    });
  }

  test('METRICS_PORT: a port of its own, or none', () => {
    expect(loadWorkerConfig({ METRICS_PORT: '9464' }).metricsPort).toBe(9464);
    expect(() => loadWorkerConfig({ METRICS_PORT: '3100' })).toThrow('METRICS_PORT must not be WORKER_PORT (3100)');
  });

  test('KAFKA_TOPIC_PREFIX isolates both the topic and the consumer group of a parallel run', () => {
    const { kafka } = loadWorkerConfig({ KAFKA_TOPIC_PREFIX: 'lane1.' });
    expect(kafka.topic).toBe('lane1.payments.events');
    expect(kafka.group).toBe('lane1.ledger-worker');
  });

  test('KAFKA_BROKERS is trimmed', () => {
    expect(loadWorkerConfig({ KAFKA_BROKERS: ' a:9092 , b:9092 ,' }).kafka.brokers).toEqual(['a:9092', 'b:9092']);
  });

  for (const [name, value] of [
    ['WORKER_PORT', 'abc'],
    ['WORKER_PORT', '0'],
    ['WORKER_PORT', '70000'],
    ['KAFKA_TOPIC_PREFIX', 'lane 1.'],
    ['KAFKA_BROKERS', ' , '],
  ] as const) {
    test(`refuses ${name}="${value}" at start-up`, () => {
      expect(() => loadWorkerConfig({ [name]: value })).toThrow(new RegExp(name));
    });
  }
});
