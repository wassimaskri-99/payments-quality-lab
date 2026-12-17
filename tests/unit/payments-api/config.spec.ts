import { test, expect } from '@playwright/test';
import { loadConfig } from '../../../services/payments-api/src/main/config';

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

  test('KAFKA_BROKERS is trimmed and enables Kafka', () => {
    expect(loadConfig({ KAFKA_BROKERS: ' a:9092 , b:9092 ,' }).kafka?.brokers).toEqual(['a:9092', 'b:9092']);
  });
});
