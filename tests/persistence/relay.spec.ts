import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresPendingEvents } from '@payments-api/infrastructure/persistence/postgres/postgres-outbox';
import { PostgresUnitOfWork } from '@payments-api/infrastructure/persistence/postgres/postgres-unit-of-work';
import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { adminSettings, poolSettings, sql } from '@support/database';
import { newResourceId } from '@support/events';
import { aContext, anEvent } from '@support/payment-events';
import { expect, test } from '@support/persistence-test';

// What only a durable outbox does: keep the events, and hand them to the relay (port PendingEvents).
let db: PostgresDatabase;
let unitOfWork: PostgresUnitOfWork;
let pendingEvents: PostgresPendingEvents;
test.beforeAll(({ database }) => {
  db = new PostgresDatabase(poolSettings(database), () => undefined);
  unitOfWork = new PostgresUnitOfWork(db);
  pendingEvents = new PostgresPendingEvents(db);
});
test.beforeEach(async ({ database }) => {
  await sql(adminSettings(database), 'TRUNCATE app.outbox, app.webhook_receipts');
});
test.afterAll(() => db.close());

const accept = (event: PaymentEvent, ctx = aContext()) =>
  unitOfWork.run(async ({ receipts, outbox }) => {
    if (!(await receipts.firstReceipt(event))) return 'duplicate';
    await outbox.add(event, ctx);
    return 'accepted';
  });
/** Publishes one batch and returns what was published. */
const relay = async (limit = 10) => {
  const seen: PaymentEvent[] = [];
  const batch = await pendingEvents.publishBatch(limit, async event => void seen.push(event));
  expect(batch).toEqual({ published: seen.length });
  return seen;
};

test.describe('Outbox and its relay — PostgreSQL (persistence)', () => {
  test('an event added to a unit of work that fails is never published; the retry is', async () => {
    const event = anEvent();
    const failed = unitOfWork.run(async ({ receipts, outbox }) => {
      await receipts.firstReceipt(event);
      await outbox.add(event, aContext());
      return Promise.reject(new Error('broken on purpose'));
    });
    await expect(failed).rejects.toThrow('broken on purpose');
    expect(await relay()).toEqual([]);
    expect(await accept(event)).toBe('accepted');
    expect(await relay()).toEqual([event]);
  });

  test('an event is not published before its unit of work is committed', async () => {
    await unitOfWork.run(async ({ outbox }) => {
      await outbox.add(anEvent(), aContext());
      expect(await relay()).toEqual([]);
    });
    expect(await relay()).toHaveLength(1);
  });

  test('the relay gets the event and the request id exactly as they were stored, once', async () => {
    const [event, ctx] = [anEvent(), aContext()];
    await accept(event, ctx);
    const seen: unknown[] = [];
    await pendingEvents.publishBatch(10, async (e, c) => void seen.push(e, c));
    expect(seen).toEqual([event, ctx]);
    expect(await relay()).toEqual([]);
  });

  test('events of one resource come one batch after the other, in order', async () => {
    const [a, b] = [newResourceId(), newResourceId()];
    const events = [anEvent(a, 0), anEvent(a, 1), anEvent(b, 0), anEvent(a, 2)];
    for (const event of events) await accept(event);
    expect(await relay()).toEqual([events[0], events[2]]);
    expect(await relay()).toEqual([events[1]]);
    expect(await relay()).toEqual([events[3]]);
  });

  test('a batch is never larger than its limit', async () => {
    for (let i = 0; i < 5; i++) await accept(anEvent());
    expect(await relay(2)).toHaveLength(2);
    expect(await relay(2)).toHaveLength(2);
    expect(await relay(2)).toHaveLength(1);
  });

  test('a refused event stays pending, holds back its resource only, and lets the others go first', async () => {
    const bad = newResourceId('bad_');
    const [refused, next, other] = [anEvent(bad, 0), anEvent(bad, 1), anEvent()];
    const ctx = aContext();
    for (const event of [refused, next, other]) await accept(event, ctx);
    const refuseBad = (e: PaymentEvent) =>
      e.eventId === refused.eventId ? Promise.reject(new Error('message too large')) : Promise.resolve();

    // what an operator needs to find it: which event, of which resource, tried how many times, since when
    const { eventId, resourceId } = refused;
    const failure = {
      ...{ reason: 'message too large', eventId, resourceId, requestId: ctx.requestId },
      waitingSince: expect.any(Date),
    };
    expect(await pendingEvents.publishBatch(10, refuseBad)).toEqual({
      published: 0,
      failure: { ...failure, attempts: 1 },
    });
    expect(await pendingEvents.publishBatch(10, refuseBad)).toEqual({
      published: 1,
      failure: { ...failure, attempts: 2 },
    });
    expect((await pendingEvents.backlog()).pending).toBe(2);
    expect(await relay()).toEqual([refused]);
    expect(await relay()).toEqual([next]);
  });

  test('two relays at the same time never get the same event, nor overtake each other on a resource', async () => {
    const rid = newResourceId();
    await accept(anEvent(rid, 0));
    await accept(anEvent(rid, 1));
    let secondRelay: PaymentEvent[] = [];
    const first = await pendingEvents.publishBatch(1, async () => {
      secondRelay = await relay(); // the first event is being published, the next one must wait
    });
    expect(first).toEqual({ published: 1 });
    expect(secondRelay).toEqual([]);
    expect(await relay()).toEqual([anEvent(rid, 1)]);
  });

  test('the backlog counts the pending events and the age of the oldest', async () => {
    expect(await pendingEvents.backlog()).toEqual({ pending: 0, oldestAgeSeconds: 0 });
    await accept(anEvent());
    await accept(anEvent());
    await expect.poll(async () => (await pendingEvents.backlog()).oldestAgeSeconds).toBeGreaterThan(0);
    expect((await pendingEvents.backlog()).pending).toBe(2);
  });

  test('the purge forgets old receipts, never an event that is still pending', async () => {
    const event = anEvent();
    await accept(event);
    expect(await pendingEvents.purge(event.receivedAt)).toBe(0);
    await pendingEvents.purge(new Date(event.receivedAt.getTime() + 1));
    expect(await relay()).toEqual([event]);
    expect(await accept(event)).toBe('accepted');
  });
});
