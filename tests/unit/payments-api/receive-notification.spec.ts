import { test, expect } from '@playwright/test';
import type { TransactionalStores, UnitOfWork } from '@payments-api/application/ports/unit-of-work';
import { ReceiveProviderNotification } from '@payments-api/application/use-cases/receive-provider-notification';
import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { InMemoryEvents } from '@payments-api/infrastructure/persistence/in-memory/in-memory-events';
import { InMemoryPayerRepository } from '@payments-api/infrastructure/persistence/in-memory-payer-repository';
import { InMemoryUnitOfWork } from '@payments-api/infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { context, fixedClock } from './fakes';

const cmd = { eventType: 'PAYIN_NORMAL_SUCCEEDED', resourceId: 'payin_1', unixDate: 1765980000 };

/** The real in-memory storage, whose outbox can refuse the next events. */
class Storage implements UnitOfWork {
  readonly events = new InMemoryEvents();
  failures = 0;
  private readonly unitOfWork = new InMemoryUnitOfWork(this.events, new Map(), new InMemoryPayerRepository());

  run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T> {
    return this.unitOfWork.run(stores =>
      work({
        ...stores,
        outbox: {
          add: (event, ctx) =>
            this.failures-- > 0 ? Promise.reject(new Error('storage down')) : stores.outbox.add(event, ctx),
        },
      }),
    );
  }

  /** What the relay would publish. */
  async stored() {
    const sent: { event: PaymentEvent; requestId: string }[] = [];
    await this.events.publishBatch(100, async (event, ctx) => void sent.push({ event, requestId: ctx.requestId }));
    return sent;
  }
}

function setup() {
  const storage = new Storage();
  return { storage, useCase: new ReceiveProviderNotification(storage, fixedClock()) };
}

test.describe('ReceiveProviderNotification use case (unit, in-memory storage)', () => {
  test('stores the event once, then answers duplicate', async () => {
    const { storage, useCase } = setup();
    expect(await useCase.execute(cmd, context())).toBe('published');
    expect(await useCase.execute(cmd, context())).toBe('duplicate');
    const stored = await storage.stored();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.event.receivedAt.toISOString()).toBe('2026-12-17T15:00:00.000Z');
  });

  test('stores the event with the request id of the webhook call', async () => {
    const { storage, useCase } = setup();
    const requestId = '7d9f1e2a-4b6c-4d8e-a0f1-b2c3d4e5f6a7';
    await useCase.execute(cmd, context(requestId));
    expect((await storage.stored()).map(s => s.requestId)).toEqual([requestId]);
  });

  test('concurrent identical notifications store one event', async () => {
    const { storage, useCase } = setup();
    const outcomes = await Promise.all([1, 2, 3, 4].map(() => useCase.execute(cmd, context())));
    expect(outcomes.filter(o => o === 'published')).toHaveLength(1);
    expect(await storage.stored()).toHaveLength(1);
  });

  test('storage down: the error goes up, and the retry is stored (not lost as a duplicate)', async () => {
    const { storage, useCase } = setup();
    storage.failures = 1;
    await expect(useCase.execute(cmd, context())).rejects.toThrow('storage down');
    expect(await storage.stored()).toEqual([]);
    expect(await useCase.execute(cmd, context())).toBe('published');
    expect(await storage.stored()).toHaveLength(1);
  });
});
