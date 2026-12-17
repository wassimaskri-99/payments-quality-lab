import { test, expect } from '@playwright/test';
import { loadConfig } from '@payments-api/main/config';

test.describe('main/config (unit)', () => {
  test('defaults: mock provider, no Kafka, port 3000', () => {
    const cfg = loadConfig({});
    expect(cfg.port).toBe(3000);
    expect(cfg.provider.mode).toBe('mock');
    expect(cfg.kafka).toBeUndefined();
    expect(cfg.testHooks).toBe(false);
  });

  test('sandbox without keys fails fast', () => {
    expect(() => loadConfig({ PROVIDER_MODE: 'sandbox' })).toThrow(/MANGOPAY_CLIENT_ID and MANGOPAY_API_KEY/);
  });

  for (const [name, value] of [
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['PROVIDER_TIMEOUT_MS', '-1'],
    ['PROVIDER_MAX_ATTEMPTS', '1.5'],
    ['MANGOPAY_BASE_URL', 'not a url'],
    ['PROVIDER_MODE', 'prod'],
  ] as const) {
    test(`refuses ${name}=${value} at start-up`, () => {
      expect(() => loadConfig({ [name]: value })).toThrow(new RegExp(name));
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
});
