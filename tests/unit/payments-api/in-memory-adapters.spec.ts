import { expect, test } from '@playwright/test';
import { InMemoryIdempotencyRecords } from '@payments-api/infrastructure/idempotency/in-memory-idempotency-records';
import { Journal } from '@payments-api/infrastructure/persistence/in-memory/journal';
import { KeyedLocks } from '@payments-api/infrastructure/persistence/in-memory/keyed-locks';
import { InMemoryPayerRepository } from '@payments-api/infrastructure/persistence/in-memory-payer-repository';
import { newResourceId } from '@support/events';
import { aContext, anEvent } from '@support/payment-events';
import { accountRepositorySuite } from '@support/suites/account-repository.suite';
import { dashboardFiguresSuite, type FiguresStorage } from '@support/suites/dashboard-figures.suite';
import { idempotencyStoreSuite } from '@support/suites/idempotency-store.suite';
import { payerRepositorySuite } from '@support/suites/payer-repository.suite';
import { paymentListsSuite } from '@support/suites/payment-lists.suite';
import { refundRepositorySuite } from '@support/suites/refund-repository.suite';
import { sessionStorageSuite } from '@support/suites/session-storage.suite';
import { unitOfWorkSuite, type EventStorage } from '@support/suites/unit-of-work.suite';
import { FakePublisher, inMemoryStores } from './fakes';

// The same suites run against PostgreSQL in tests/persistence.
const records = new InMemoryIdempotencyRecords();
idempotencyStoreSuite(test, 'memory', () => records);

const payers = new InMemoryPayerRepository();
payerRepositorySuite(test, 'memory', () => payers);

let storage: EventStorage & FiguresStorage;
test.beforeEach(() => {
  const publisher = new FakePublisher();
  const { receipts, ...stores } = inMemoryStores(publisher);
  storage = {
    ...stores,
    purgeEvents: before => receipts.purge(before),
    published: () => Promise.resolve(publisher.sent.splice(0)),
  };
});
unitOfWorkSuite(test, 'memory', () => storage);
accountRepositorySuite(test, 'memory', () => storage);
sessionStorageSuite(test, 'memory', () => storage);
paymentListsSuite(test, 'memory', () => storage);
refundRepositorySuite(test, 'memory', () => storage);
dashboardFiguresSuite(test, 'memory', () => storage);

test.describe('In-memory unit of work while Kafka is slow (unit)', () => {
  /** A publisher that answers only when the test says so. */
  class SlowPublisher extends FakePublisher {
    readonly waiting = new Map<string, () => void>();
    override async publish(...[event, ctx]: Parameters<FakePublisher['publish']>): Promise<void> {
      await new Promise<void>(resolve => this.waiting.set(event.eventId, resolve));
      await super.publish(event, ctx);
    }
  }

  test('a slow publication holds back its own resource only', async () => {
    const publisher = new SlowPublisher();
    const { unitOfWork } = inMemoryStores(publisher);
    const rid = newResourceId();
    const [first, next, other] = [anEvent(rid, 0), anEvent(rid, 1), anEvent()];
    const [firstAdded, nextAdded, otherAdded] = [first, next, other].map(event =>
      unitOfWork.run(({ outbox }) => outbox.add(event, aContext())),
    );

    await expect.poll(() => [...publisher.waiting.keys()]).toEqual([first.eventId, other.eventId]);
    publisher.waiting.get(other.eventId)!();
    await otherAdded;
    expect(publisher.sent).toEqual([other]);

    publisher.waiting.get(first.eventId)!();
    await firstAdded;
    await expect.poll(() => publisher.waiting.has(next.eventId)).toBe(true);
    publisher.waiting.get(next.eventId)!();
    await nextAdded;
    expect(publisher.sent).toEqual([other, first, next]);
  });
});

test('in-memory locks: the same key asked twice at once by one unit does not block it, and is freed at its end', async () => {
  const locks = new KeyedLocks();
  const first = new Journal(locks);
  await Promise.all([first.lock('a'), first.lock('a')]);
  const second = new Journal(locks);
  const waiting = second.lock('a');
  first.releaseLocks();
  await waiting;
  second.releaseLocks();
  await new Journal(locks).lock('a');
});
