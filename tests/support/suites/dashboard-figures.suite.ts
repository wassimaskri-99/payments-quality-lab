import { expect, type test as baseTest } from '@playwright/test';
import type { DashboardFigures } from '@payments-api/application/ports/dashboard-figures';
import { type PayinOutcome, settlePayin } from '@payments-api/domain/payin/payin';
import { paymentEventFrom } from '@payments-api/domain/payment-event/payment-event';
import { type Currency, Money } from '@payments-api/domain/payin/value-objects';
import { acknowledgeRefund, refuseRefund } from '@payments-api/domain/refund/refund';
import { aContext, aPayin } from '../payment-events';
import { aPayer } from './payer-repository.suite';
import { aRefund } from './refund-repository.suite';
import { anAdmin, type SessionStorage } from './session-storage.suite';

export interface FiguresStorage extends SessionStorage {
  readonly figures: DashboardFigures;
}

const at = (minutes: number) => new Date(Date.parse('2026-12-25T10:00:00.000Z') + minutes * 60_000);

/** `storage` must be empty at the start of each test: the sums are those of everything. */
export function dashboardFiguresSuite(test: typeof baseTest, adapter: string, storage: () => FiguresStorage) {
  const query = {
    from: at(0),
    to: at(10),
    latePayins: { from: at(0), to: at(5) },
    lateRefunds: { readFrom: at(0), askedFrom: at(3), to: at(5) },
    settledAfter: at(1),
    endedAfter: at(1),
  };
  const setUp = async () => {
    const [payer, admin] = [await storage().payers.save(aPayer()), anAdmin()];
    await storage().unitOfWork.run(({ accounts }) => accounts.create(admin));
    const pay = async (minute: number, cents: number, currency: Currency, outcome?: PayinOutcome) => {
      const started = { ...aPayin(payer.id, at(minute)), amount: Money.create(cents, currency) };
      const ended = outcome && settlePayin(started, outcome, at(minute + 1));
      await storage().unitOfWork.run(async ({ payins }) => {
        await payins.create(started, aContext());
        if (ended) await payins.changeStatus(ended, 'CREATED', aContext());
      });
      return ended ?? started;
    };
    type Paid = Awaited<ReturnType<typeof pay>>;
    const giveBack = async (
      payin: Paid,
      minute: number,
      cents: number,
      end: 'SUCCEEDED' | 'refused' | 'known' | 'lost',
    ) => {
      const amount = Money.create(cents, payin.amount.currency);
      const refund = aRefund(payin, admin, { amount, createdAt: at(minute) });
      const providerRefundId = `refund_m_${refund.id}`;
      const result = end === 'SUCCEEDED' ? { result: { status: 'SUCCEEDED' } as const } : {};
      await storage().unitOfWork.run(async ({ refunds }) => {
        await refunds.create(refund);
        if (end === 'refused') await refunds.update(refuseRefund(refund, at(minute + 1)));
        if (end === 'SUCCEEDED' || end === 'known') {
          await refunds.update(acknowledgeRefund(refund, { providerRefundId, ...result }, at(minute + 1)));
        }
      });
    };
    return { pay, giveBack };
  };

  test.describe(`DashboardFigures contract — ${adapter}`, () => {
    test('nothing yet', async () => {
      expect(await storage().figures.read(query)).toEqual({
        payins: [],
        refunds: [],
        payinsWithoutResult: { count: 0, abandoned: 0 },
        refundsWithoutResult: { count: 0, abandoned: 0 },
        endedWithoutNotification: 0,
        settled: [],
      });
    });

    test('pay-ins and refunds of the period, from included and to excluded; the settled sums since the beginning', async () => {
      const { pay, giveBack } = await setUp();
      const old = await pay(-1, 10_000, 'EUR', { status: 'SUCCEEDED' });
      const first = await pay(0, 2500, 'EUR', { status: 'SUCCEEDED' });
      await pay(1, 2500, 'EUR', { status: 'SUCCEEDED' });
      await pay(2, 700, 'EUR', { status: 'FAILED', failureCode: '101101' });
      await pay(9, 100, 'USD');
      await pay(10, 1, 'GBP', { status: 'SUCCEEDED' });
      await giveBack(old, -1, 300, 'SUCCEEDED');
      await giveBack(first, 0, 1000, 'SUCCEEDED');
      await giveBack(first, 1, 500, 'refused');
      await giveBack(old, 9, 40, 'SUCCEEDED');
      await giveBack(old, 10, 5, 'SUCCEEDED');
      const { payins, refunds, settled } = await storage().figures.read(query);
      expect(payins).toHaveLength(3);
      expect(payins).toEqual(
        expect.arrayContaining([
          { currency: 'EUR', status: 'SUCCEEDED', count: 2, value: 5000 },
          { currency: 'EUR', status: 'FAILED', count: 1, value: 700 },
          { currency: 'USD', status: 'CREATED', count: 1, value: 100 },
        ]),
      );
      expect(refunds).toEqual([{ currency: 'EUR', count: 2, value: 1040 }]);
      expect(settled).toEqual([
        // recent: settled after 1, excluded, whatever the date of creation, and without what has failed
        { currency: 'EUR', value: 15_000 - 1345, recent: { received: 2500, given: 45 } },
        { currency: 'GBP', value: 1, recent: { received: 1, given: 0 } },
      ]);
    });

    test('without a result: late, not yet late, or abandoned; a refund that Mangopay does not know is abandoned sooner', async () => {
      const { pay, giveBack } = await setUp();
      for (const minute of [-1, 0, 5, 6]) await pay(minute, 100, 'EUR');
      const paid = await pay(-9, 2500, 'EUR', { status: 'SUCCEEDED' });
      for (const minute of [-1, 0, 5, 6]) await giveBack(paid, minute, 1, 'known');
      for (const minute of [2, 3, 6]) await giveBack(paid, minute, 1, 'lost');
      const { payinsWithoutResult, refundsWithoutResult } = await storage().figures.read(query);
      expect(payinsWithoutResult).toEqual({ count: 2, abandoned: 1 });
      expect(refundsWithoutResult).toEqual({ count: 3, abandoned: 2 });
    });

    test('pay-ins ended without their notification: those since the last notified one, each result apart', async () => {
      const { pay } = await setUp();
      const silence = async () => (await storage().figures.read(query)).endedWithoutNotification;
      const notified = (type: string, resourceId: string) =>
        storage().unitOfWork.run(({ receipts }) =>
          receipts.firstReceipt(paymentEventFrom({ eventType: type, resourceId, unixDate: 1_765_980_000 }, at(3))),
        );
      const SUCCEEDED = { status: 'SUCCEEDED' } as const;
      await pay(0, 1, 'EUR', SUCCEEDED); // ended at 1, excluded
      await pay(1, 1, 'EUR', SUCCEEDED);
      const second = await pay(2, 1, 'EUR', SUCCEEDED);
      await pay(3, 1, 'EUR', { status: 'FAILED' });
      await pay(3, 1, 'EUR');
      expect(await silence()).toBe(2);
      // neither the notification of another result, nor the one of an id that nobody knows
      await notified('PAYIN_NORMAL_FAILED', second.providerPayinId);
      await notified('PAYIN_NORMAL_SUCCEEDED', 'payin_of_nobody');
      expect(await silence()).toBe(2);
      await notified('PAYIN_NORMAL_SUCCEEDED', second.providerPayinId);
      expect(await silence()).toBe(1); // the failed one
      for (const minute of [4, 5]) await pay(minute, 1, 'EUR', SUCCEEDED);
      expect(await silence()).toBe(2);
    });
  });
}
