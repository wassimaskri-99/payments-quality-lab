import { expect, type test as baseTest } from '@playwright/test';
import type { PayerRepository } from '@payments-api/application/ports/payer-repository';
import type { PayinRepository } from '@payments-api/application/ports/payin-repository';
import type { UnitOfWork } from '@payments-api/application/ports/unit-of-work';
import { type Payin, settlePayin } from '@payments-api/domain/payin/payin';
import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { newResourceId } from '../events';
import { aContext, anEvent, aPayin } from '../payment-events';
import { aPayer } from './payer-repository.suite';

export interface EventStorage {
  readonly unitOfWork: UnitOfWork;
  readonly payers: PayerRepository;
  purgeEvents(before: Date): Promise<number>;
  /** The events published since the last call. */
  published(): Promise<PaymentEvent[]>;
}

// One suite for the ports UnitOfWork, WebhookDedupStore, Outbox and PayinRepository, against memory (unit) and PostgreSQL
// (persistence). What only a durable outbox does (PendingEvents) is in tests/persistence/relay.spec.ts.
export function unitOfWorkSuite(test: typeof baseTest, adapter: string, storage: () => EventStorage) {
  const accept = (event: PaymentEvent, ctx = aContext()) =>
    storage().unitOfWork.run(async ({ receipts, outbox }) => {
      if (!(await receipts.firstReceipt(event))) return 'duplicate';
      await outbox.add(event, ctx);
      return 'accepted';
    });
  const inUnit = <T>(work: (payins: PayinRepository) => Promise<T>) =>
    storage().unitOfWork.run(({ payins }) => work(payins));
  const broken = () => Promise.reject(new Error('broken on purpose'));

  test.describe(`Webhook receipts and events contract — ${adapter}`, () => {
    test('a notification is accepted once, also when it comes 10 times at once', async () => {
      const event = anEvent();
      const outcomes = await Promise.all(Array.from({ length: 10 }, () => accept(event)));
      expect(outcomes.filter(o => o === 'accepted')).toHaveLength(1);
      expect(await storage().published()).toEqual([event]);
    });

    test('a failed unit of work leaves nothing: the retry is accepted, its event published once', async () => {
      const event = anEvent();
      const payer = await storage().payers.save(aPayer());
      const payin = aPayin(payer.id);
      const failed = storage().unitOfWork.run(async ({ receipts, payins }) => {
        await payins.create(payin, aContext());
        await receipts.firstReceipt(event);
        return broken();
      });
      await expect(failed).rejects.toThrow('broken on purpose');

      expect(await storage().published()).toEqual([]);
      expect(await inUnit(payins => payins.findById(payin.id))).toBeUndefined();
      expect(await accept(event)).toBe('accepted');
      expect(await storage().published()).toEqual([event]);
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

    test('events of one resource are published in the order they were accepted', async () => {
      const rid = newResourceId();
      const events = [anEvent(rid, 0), anEvent(rid, 1), anEvent(rid, 2)];
      for (const event of events) await accept(event);
      expect(await storage().published()).toEqual(events);
    });

    test('a result notified for a resource is found, until its receipt is purged; other notifications are not one', async () => {
      const hasResultOf = (rid: string) => storage().unitOfWork.run(({ receipts }) => receipts.hasResultOf(rid));
      const [paid, failed, created] = [anEvent(), anEvent(), anEvent()];
      await accept(paid);
      await accept({ ...failed, type: 'PAYIN_NORMAL_FAILED' });
      await accept({ ...created, type: 'PAYIN_NORMAL_CREATED' });
      expect(await hasResultOf(paid.resourceId)).toBe(true);
      expect(await hasResultOf(failed.resourceId)).toBe(true);
      expect(await hasResultOf(created.resourceId)).toBe(false);
      expect(await hasResultOf(newResourceId())).toBe(false);
      await storage().purgeEvents(new Date(paid.receivedAt.getTime() + 1));
      expect(await hasResultOf(paid.resourceId)).toBe(false);
    });

    test('the purge forgets the receipts older than its date, not the others', async () => {
      const event = anEvent();
      await accept(event);
      await storage().purgeEvents(event.receivedAt);
      expect(await accept(event)).toBe('duplicate');
      await storage().purgeEvents(new Date(event.receivedAt.getTime() + 1));
      expect(await accept(event)).toBe('accepted');
    });
  });

  test.describe(`PayinRepository contract — ${adapter}`, () => {
    const aStoredPayin = async (creation = aContext()) => {
      const payin = aPayin((await storage().payers.save(aPayer())).id);
      await inUnit(payins => payins.create(payin, creation));
      return payin;
    };
    const later = new Date('2026-12-18T10:05:00.000Z');

    test('a stored pay-in is read back identical, by its id and by the id of Mangopay', async () => {
      const creation = aContext();
      const payin = await aStoredPayin(creation);
      expect(await inUnit(payins => payins.findById(payin.id))).toEqual(payin);
      expect(await inUnit(payins => payins.creationRequestId(payin.id))).toBe(creation.requestId);
      expect(await inUnit(payins => payins.creationRequestId(aPayin(payin.payerId).id))).toBeUndefined();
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

    test('the pay-ins without a result: in a window of dates, by date then id, page after page', async () => {
      // years of its own: with PostgreSQL the other tests leave pay-ins in the same table
      const at = (ms: number) => new Date(Date.UTC(2001, 0, 1) + ms);
      const payer = await storage().payers.save(aPayer());
      const [before, first, twinA, twinB, settled, last, after] = [0, 1, 2, 2, 3, 4, 5].map(ms =>
        aPayin(payer.id, at(ms)),
      );
      for (const payin of [last, twinB, settled, after, first, twinA, before]) {
        await inUnit(payins => payins.create(payin!, aContext()));
      }
      const ended = settlePayin(settled!, { status: 'SUCCEEDED' }, later);
      await inUnit(payins => payins.changeStatus(ended, 'CREATED', aContext()));

      const window = { from: at(1), to: at(4), limit: 2 };
      const page = (after?: Payin) => inUnit(payins => payins.findUnsettled({ ...window, after }));
      const twins = [twinA!, twinB!].sort((a, b) => (a.id < b.id ? -1 : 1));
      expect(await page()).toEqual([first, twins[0]]);
      expect(await page(twins[0])).toEqual([twins[1], last]);
      expect(await page(last)).toEqual([]);
      expect(await inUnit(payins => payins.countUnsettledBefore(at(2)))).toBe(2);
    });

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
