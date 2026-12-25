import { test, expect } from '@playwright/test';
import type { PaymentEventPublisher } from '@payments-api/application/ports/event-publisher';
import { ReceiveProviderNotification } from '@payments-api/application/use-cases/receive-provider-notification';
import { DirectOutbox } from '@payments-api/infrastructure/messaging/direct-outbox';
import { InMemoryPayerRepository } from '@payments-api/infrastructure/persistence/in-memory-payer-repository';
import { InMemoryReceipts } from '@payments-api/infrastructure/persistence/in-memory/in-memory-receipts';
import { InMemoryUnitOfWork } from '@payments-api/infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { FakePayinProvider, FakePublisher, context, fixedClock } from './fakes';

const cmd = { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: 'payin_1', unixDate: 1765980000 };

/** The real storage of PERSISTENCE=memory, in front of a fake event bus. */
function setup(publisher: PaymentEventPublisher = new FakePublisher(), unknownSuccesses: string[] = []) {
  const unitOfWork = new InMemoryUnitOfWork({
    receipts: new InMemoryReceipts(),
    outbox: new DirectOutbox(publisher),
    payins: new Map(),
    payers: new InMemoryPayerRepository(),
  });
  return new ReceiveProviderNotification({
    unitOfWork,
    provider: new FakePayinProvider(),
    clock: fixedClock(),
    onUnknownSuccess: ({ resourceId }, { requestId }) => void unknownSuccesses.push(`${resourceId} ${requestId}`),
  });
}

test.describe('ReceiveProviderNotification use case (unit, in-memory storage)', () => {
  test('publishes the event once, then answers duplicate', async () => {
    const publisher = new FakePublisher();
    const useCase = setup(publisher);
    expect(await useCase.execute(cmd, context())).toBe('published');
    expect(await useCase.execute(cmd, context())).toBe('duplicate');
    expect(publisher.sent).toHaveLength(1);
    expect(publisher.sent[0]?.receivedAt.toISOString()).toBe('2026-12-17T15:00:00.000Z');
  });

  test('a success of a pay-in we do not know is told once, a failure is not', async () => {
    const unknownSuccesses: string[] = [];
    const useCase = setup(new FakePublisher(), unknownSuccesses);
    await useCase.execute({ ...cmd, eventType: 'PAYIN_NORMAL_FAILED' }, context());
    expect(unknownSuccesses).toEqual([]);
    await useCase.execute(cmd, context());
    expect(unknownSuccesses).toHaveLength(1);
    await useCase.execute(cmd, context()); // duplicate
    expect(unknownSuccesses).toEqual([`payin_1 ${context().requestId}`]);
  });

  test('a success that is not accepted is not told yet: it comes again', async () => {
    const publisher = new FakePublisher();
    publisher.failures = 1;
    const unknownSuccesses: string[] = [];
    await expect(setup(publisher, unknownSuccesses).execute(cmd, context())).rejects.toThrow();
    expect(unknownSuccesses).toEqual([]);
  });

  test('publishes the event with the request id of the webhook call', async () => {
    const publisher = new FakePublisher();
    const requestId = '7d9f1e2a-4b6c-4d8e-a0f1-b2c3d4e5f6a7';
    await setup(publisher).execute(cmd, context(requestId));
    expect(publisher.requestIds).toEqual([requestId]);
  });

  test('concurrent identical notifications publish one event', async () => {
    const publisher = new FakePublisher();
    const useCase = setup(publisher);
    const outcomes = await Promise.all([1, 2, 3, 4].map(() => useCase.execute(cmd, context())));
    expect([...outcomes].sort()).toEqual(['duplicate', 'duplicate', 'duplicate', 'published']);
    expect(publisher.sent).toHaveLength(1);
  });

  test('event bus down: EVENT_BUS_UNAVAILABLE with the reason, and the retry is published (not lost as a duplicate)', async () => {
    const publisher = new FakePublisher();
    publisher.failures = 1;
    const useCase = setup(publisher);
    await expect(useCase.execute(cmd, context())).rejects.toMatchObject({
      code: 'EVENT_BUS_UNAVAILABLE',
      details: { reason: 'broker down' },
    });
    expect(publisher.sent).toEqual([]);
    expect(await useCase.execute(cmd, context())).toBe('published');
    expect(publisher.sent).toHaveLength(1);
  });

  test('event bus down for the first of two identical notifications: the second one is published', async () => {
    const publisher = new FakePublisher();
    publisher.failures = 1;
    const useCase = setup(publisher);
    const outcomes = await Promise.allSettled([1, 2].map(() => useCase.execute(cmd, context())));
    expect(outcomes.map(o => o.status)).toEqual(['rejected', 'fulfilled']);
    expect(publisher.sent).toHaveLength(1);
  });
});
