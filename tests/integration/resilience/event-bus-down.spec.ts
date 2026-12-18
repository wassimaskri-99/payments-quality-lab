import { test, expect } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { validateAgainst } from '@support/contract';
import { hookUrl, newResourceId } from '@support/events';

// A broker that is really unreachable (nothing listens on port 1), with PERSISTENCE=memory: nothing durable can hold
// the event, so it must not be accepted. The same failure with PostgreSQL: tests/persistence/outbox.spec.ts.
test.describe('Kafka unreachable, PERSISTENCE=memory', () => {
  let app: FastifyInstance;
  test.beforeEach(() => {
    app = buildApp(
      loadConfig({
        PERSISTENCE: 'memory',
        KAFKA_BROKERS: '127.0.0.1:1',
        KAFKA_PUBLISH_TIMEOUT_MS: '300',
        LOG: 'off',
        TEST_HOOKS: '1',
      }),
    );
  });
  test.afterEach(() => app.close());
  const hook = () => hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: newResourceId(), Date: 1765980000 });

  test('the webhook answers 503 EVENT_BUS_UNAVAILABLE, also to the retry: Mangopay keeps the notification', async () => {
    const url = hook();
    for (const attempt of ['first call', 'retry']) {
      const res = await app.inject(url);
      expect(res.statusCode, attempt).toBe(503);
      expect(validateAgainst('Error', res.json())).toEqual([]);
      expect(res.json().code, attempt).toBe('EVENT_BUS_UNAVAILABLE');
    }
    expect((await app.inject('/__test/outbox')).json()).toEqual({ pending: 0, oldestAgeSeconds: 0 });
  });

  test('10 notifications at once are all refused within the 2 s of Mangopay: none waits for the others', async () => {
    const started = performance.now();
    const answers = await Promise.all(Array.from({ length: 10 }, () => app.inject(hook())));
    expect(answers.map(a => a.statusCode)).toEqual(Array(10).fill(503));
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test('/ready is 503 and /health 200', async () => {
    const ready = await app.inject('/ready');
    expect([ready.statusCode, ready.json().code]).toEqual([503, 'NOT_READY']);
    expect((await app.inject('/health')).statusCode).toBe(200);
  });
});
