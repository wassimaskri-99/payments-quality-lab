import { expect, type test as baseTest } from '@playwright/test';
import type { PendingEvents } from '@payments-api/application/ports/outbox';
import type { PayerRepository } from '@payments-api/application/ports/payer-repository';
import type { PayinRepository } from '@payments-api/application/ports/payin-repository';
import type { UnitOfWork } from '@payments-api/application/ports/unit-of-work';
import { settlePayin } from '@payments-api/domain/payin/payin';
import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { newResourceId } from '../events';
import { aContext, anEvent, aPayin } from '../payment-events';
import { aPayer } from './payer-repository.suite';

export interface EventStorage {
  readonly unitOfWork: UnitOfWork;
  readonly pendingEvents: PendingEvents;
  readonly payers: PayerRepository;
  purgeEvents(before: Date): Promise<number>;
}

// One suite for the ports UnitOfWork, WebhookDedupStore, Outbox, PendingEvents and PayinRepository, against memory
// (unit) and PostgreSQL (persistence). `storage` must give an empty outbox to each test.
export function unitOfWorkSuite(test: typeof baseTest, adapter: string, storage: () => EventStorage) {
  const accept = (event: PaymentEvent, ctx = aContext()) =>
    storage().unitOfWork.run(async ({ receipts, outbox }) => {
      if (!(await receipts.firstReceipt(event))) return 'duplicate';
      await outbox.add(event, ctx);
      return 'accepted';
    });
  const inUnit = <T>(work: (payins: PayinRepository) => Promise<T>) =>
    storage().unitOfWork.run(({ payins }) => work(payins));
  /** Publishes one batch and returns what was published. */
  const relay = async (limit = 10) => {
    const seen: PaymentEvent[] = [];
    const batch = await storage().pendingEvents.publishBatch(limit, async event => void seen.push(event));
    expect(batch).toEqual({ published: seen.length });
    return seen;
  };
  const broken = () => Promise.reject(new Error('broken on purpose'));

  test.describe(`Webhook receipts and outbox contract — ${adapter}`, () => {
    test('a notification is accepted once, also when it comes 10 times at once', async () => {
      const event = anEvent();
      const outcomes = await Promise.all(Array.from({ length: 10 }, () => accept(event)));
      expect(outcomes.filter(o => o === 'accepted')).toHaveLength(1);
      expect(await relay()).toEqual([event]);
    });

    test('a failed unit of work leaves nothing: the retry is accepted, its event published once', async () => {
      const event = anEvent();
      const payer = await storage().payers.save(aPayer());
      const payin = aPayin(payer.id);
      const failed = storage().unitOfWork.run(async ({ receipts, outbox, payins }) => {
        await payins.create(payin, aContext());
        await receipts.firstReceipt(event);
        await outbox.add(event, aContext());
        return broken();
      });
      await expect(failed).rejects.toThrow('broken on purpose');

      expect(await relay()).toEqual([]);
      expect(await inUnit(payins => payins.findById(payin.id))).toBeUndefined();
      expect(await accept(event)).toBe('accepted');
      expect(await relay()).toEqual([event]);
    });

    test('a simultaneous duplicate is accepted when the first unit of work fails', async () => {
      const event = anEvent();
      const first = storage().unitOfWork.run(async ({ receipts }) => {
        await receipts.firstReceipt(event);
        return broken();
      });
      const second = accept(event);
      await expect(first).rejects.toThrow('broken on purpose');
      expect(await second).toBe('accepted');
    });

    test('an event is not published before its unit of work is committed', async () => {
      await storage().unitOfWork.run(async ({ outbox }) => {
        await outbox.add(anEvent(), aContext());
        expect(await relay()).toEqual([]);
      });
      expect(await relay()).toHaveLength(1);
    });

    test('the relay gets the event and the request id exactly as they were stored, once', async () => {
      const [event, ctx] = [anEvent(), aContext()];
      await accept(event, ctx);
      const seen: unknown[] = [];
      await storage().pendingEvents.publishBatch(10, async (e, c) => void seen.push(e, c));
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

      const failure = { reason: 'message too large', eventId: refused.eventId, requestId: ctx.requestId };
      const { pendingEvents } = storage();
      expect(await pendingEvents.publishBatch(10, refuseBad)).toEqual({ published: 0, failure });
      expect(await pendingEvents.publishBatch(10, refuseBad)).toEqual({ published: 1, failure });
      expect((await pendingEvents.backlog()).pending).toBe(2);
      expect(await relay()).toEqual([refused]);
      expect(await relay()).toEqual([next]);
    });

    test('two relays at the same time never get the same event, nor overtake each other on a resource', async () => {
      const rid = newResourceId();
      await accept(anEvent(rid, 0));
      await accept(anEvent(rid, 1));
      const { pendingEvents } = storage();
      let secondRelay: PaymentEvent[] = [];
      const first = await pendingEvents.publishBatch(1, async () => {
        secondRelay = await relay(); // the first event is being published, the next one must wait
      });
      expect(first).toEqual({ published: 1 });
      expect(secondRelay).toEqual([]);
      expect(await relay()).toEqual([anEvent(rid, 1)]);
    });

    test('the backlog counts the pending events and the age of the oldest', async () => {
      const { pendingEvents } = storage();
      expect(await pendingEvents.backlog()).toEqual({ pending: 0, oldestAgeSeconds: 0 });
      await accept(anEvent());
      await accept(anEvent());
      await expect.poll(async () => (await pendingEvents.backlog()).oldestAgeSeconds).toBeGreaterThan(0);
      expect((await pendingEvents.backlog()).pending).toBe(2);
    });

    test('the purge forgets old receipts, never an event that is still pending', async () => {
      const event = anEvent();
      await accept(event);
      expect(await storage().purgeEvents(event.receivedAt)).toBe(0);
      await storage().purgeEvents(new Date(event.receivedAt.getTime() + 1));
      expect(await relay()).toEqual([event]);
      expect(await accept(event)).toBe('accepted');
    });
  });

  test.describe(`PayinRepository contract — ${adapter}`, () => {
    const aStoredPayin = async () => {
      const payin = aPayin((await storage().payers.save(aPayer())).id);
      await inUnit(payins => payins.create(payin, aContext()));
      return payin;
    };
    const later = new Date('2026-12-18T10:05:00.000Z');

    test('a stored pay-in is read back identical, by its id and by the id of Mangopay', async () => {
      const payin = await aStoredPayin();
      expect(await inUnit(payins => payins.findById(payin.id))).toEqual(payin);
      expect(await inUnit(payins => payins.findByProviderPayinId(payin.providerPayinId))).toEqual(payin);
      expect(await inUnit(payins => payins.findByProviderPayinId('unknown'))).toBeUndefined();
    });

    test('storing the same Mangopay pay-in again returns the first one (retry after a crash)', async () => {
      const payin = await aStoredPayin();
      const retry = { ...payin, id: aPayin(payin.payerId).id };
      expect(await inUnit(payins => payins.create(retry, aContext()))).toEqual(payin);
      expect(await inUnit(payins => payins.findById(retry.id))).toBeUndefined();
    });

    test('a Mangopay pay-in cannot belong to another payment, nor a pay-in to an unknown payer', async () => {
      const payin = await aStoredPayin();
      const otherPayer = await storage().payers.save(aPayer());
      const stolen = { ...aPayin(otherPayer.id), providerPayinId: payin.providerPayinId };
      await expect(inUnit(payins => payins.create(stolen, aContext()))).rejects.toThrow('already linked');
      await expect(inUnit(payins => payins.create(aPayin(aPayer().id), aContext()))).rejects.toThrow();
    });

    for (const outcome of [{ status: 'SUCCEEDED' }, { status: 'FAILED', failureCode: '101001' }] as const) {
      test(`of two simultaneous changes to ${outcome.status}, one is stored`, async () => {
        const payin = await aStoredPayin();
        const settled = settlePayin(payin, outcome, later);
        const change = () => inUnit(payins => payins.changeStatus(settled, 'CREATED', aContext()));
        expect((await Promise.all([change(), change()])).sort()).toEqual([false, true]);
        expect(await inUnit(payins => payins.findById(payin.id))).toEqual(settled);
      });
    }

    test('a change of status is undone with its unit of work', async () => {
      const payin = await aStoredPayin();
      const failed = storage().unitOfWork.run(async ({ payins }) => {
        await payins.changeStatus(settlePayin(payin, { status: 'SUCCEEDED' }, later), 'CREATED', aContext());
        return broken();
      });
      await expect(failed).rejects.toThrow('broken on purpose');
      expect(await inUnit(payins => payins.findById(payin.id))).toEqual(payin);
    });
  });
}
