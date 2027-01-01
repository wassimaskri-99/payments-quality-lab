import Fastify from 'fastify';
import { test, expect } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { registerErrorPresenter } from '@payments-api/interface/http/presenters/error.presenter';
import { healthRoutes } from '@payments-api/interface/http/routes/health.routes';

const answerTo = async (error: Error) => {
  const app = Fastify();
  registerErrorPresenter(app);
  app.get('/', () => Promise.reject(error));
  return app.inject('/');
};

test.describe('HTTP answers when something is unavailable (unit)', () => {
  test('a request in progress: 409 with Retry-After', async () => {
    const res = await answerTo(
      new ApplicationError('IDEMPOTENCY_REQUEST_IN_PROGRESS', 'still running', { retryAfterSeconds: 7 }),
    );
    expect([res.statusCode, res.headers['retry-after']]).toEqual([409, '7']);
    expect(res.json()).toEqual({ code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS', message: 'still running' });
  });

  test('storage unavailable: 503, the cause stays out of the answer', async () => {
    const res = await answerTo(new ApplicationError('STORAGE_UNAVAILABLE', 'retry later', { reason: '57P01' }));
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ code: 'STORAGE_UNAVAILABLE', message: 'retry later' });
  });

  for (const [eventBus, storage, status, message] of [
    [true, true, 200, undefined],
    [true, false, 503, 'Storage unreachable'],
    [false, true, 503, 'Event bus unreachable'],
    [false, false, 503, 'Event bus unreachable'],
  ] as const) {
    test(`/ready with event bus ${eventBus ? 'up' : 'down'}, storage ${storage ? 'up' : 'down'}: ${status}`, async () => {
      const app = Fastify();
      healthRoutes(app, {
        providerMode: 'mock',
        eventBus: () => 'memory',
        eventsAccepted: () => Promise.resolve(eventBus),
        storageReady: () => Promise.resolve(storage),
      });
      const res = await app.inject('/ready');
      expect([res.statusCode, res.json().message]).toEqual([status, message]);
    });
  }
});
