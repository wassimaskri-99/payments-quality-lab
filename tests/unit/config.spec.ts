import { test, expect } from '@playwright/test';
import { loadConfig } from '../../services/payments-api/src/config';

test.describe('loadConfig (unit)', () => {
  test('defaults: mock provider, no Kafka, port 3000', () => {
    const cfg = loadConfig({});
    expect(cfg.port).toBe(3000);
    expect(cfg.provider.mode).toBe('mock');
    expect(cfg.provider.baseUrl).toBe('http://127.0.0.1:4010');
    expect(cfg.kafka).toBeUndefined();
    expect(cfg.testHooks).toBe(false);
  });

  test('sandbox mode without keys fails fast with a clear message', () => {
    expect(() => loadConfig({ PROVIDER_MODE: 'sandbox' })).toThrow(/MANGOPAY_CLIENT_ID and MANGOPAY_API_KEY/);
  });

  test('unknown provider mode is refused', () => {
    expect(() => loadConfig({ PROVIDER_MODE: 'prod' })).toThrow(/PROVIDER_MODE/);
  });

  for (const [name, value] of [
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['PROVIDER_TIMEOUT_MS', '-1'],
    ['PROVIDER_MAX_ATTEMPTS', '1.5'],
  ] as const) {
    test(`invalid ${name}=${value} is refused at start-up`, () => {
      expect(() => loadConfig({ [name]: value })).toThrow(new RegExp(name));
    });
  }

  test('invalid MANGOPAY_BASE_URL is refused', () => {
    expect(() => loadConfig({ MANGOPAY_BASE_URL: 'not a url' })).toThrow(/MANGOPAY_BASE_URL/);
  });

  test('KAFKA_BROKERS list is trimmed and enables Kafka', () => {
    const cfg = loadConfig({ KAFKA_BROKERS: ' a:9092 , b:9092 ,' });
    expect(cfg.kafka?.brokers).toEqual(['a:9092', 'b:9092']);
    expect(cfg.kafka?.topic).toBe('payments.events');
  });
});
