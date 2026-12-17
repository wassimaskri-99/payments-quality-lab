import { test, expect } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { ReceiveProviderNotification } from '@payments-api/application/use-cases/receive-provider-notification';
import { FakePublisher, fixedClock } from './fakes';

const cmd = { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: 'payin_1', unixDate: 1765980000 };

test.describe('ReceiveProviderNotification use case (unit, fake publisher)', () => {
  test('publishes once, then answers duplicate', async () => {
    const publisher = new FakePublisher();
    const useCase = new ReceiveProviderNotification(publisher, fixedClock());
    expect(await useCase.execute(cmd)).toBe('published');
    expect(await useCase.execute(cmd)).toBe('duplicate');
    expect(publisher.sent).toHaveLength(1);
    expect(publisher.sent[0]?.receivedAt.toISOString()).toBe('2026-12-17T15:00:00.000Z');
  });

  test('concurrent identical notifications publish once', async () => {
    const publisher = new FakePublisher();
    const useCase = new ReceiveProviderNotification(publisher, fixedClock());
    const outcomes = await Promise.all([1, 2, 3, 4].map(() => useCase.execute(cmd)));
    expect(outcomes.filter(o => o === 'published')).toHaveLength(1);
    expect(publisher.sent).toHaveLength(1);
  });

  test('bus down -> EVENT_BUS_UNAVAILABLE, and the retry is published (not lost as duplicate)', async () => {
    const publisher = new FakePublisher();
    publisher.failures = 1;
    const useCase = new ReceiveProviderNotification(publisher, fixedClock());
    const err = await useCase.execute(cmd).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplicationError);
    expect((err as ApplicationError).code).toBe('EVENT_BUS_UNAVAILABLE');
    expect((err as ApplicationError).message).toBe('Event not stored, retry later');
    expect(await useCase.execute(cmd)).toBe('published');
  });
});
