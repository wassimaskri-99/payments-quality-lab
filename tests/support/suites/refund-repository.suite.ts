import { randomBytes, randomUUID } from 'node:crypto';
import { expect, type test as baseTest } from '@playwright/test';
import { type AdminAccount } from '@payments-api/domain/account/account';
import type { PayinRepository } from '@payments-api/application/ports/payin-repository';
import type { RefundRepository } from '@payments-api/application/ports/refund-repository';
import { type Payin, settlePayin } from '@payments-api/domain/payin/payin';
import { Money } from '@payments-api/domain/payin/value-objects';
import {
  acknowledgeRefund,
  type NewRefund,
  type Refund,
  refundObstacle,
  RefundId,
  refuseRefund,
  requestRefund,
} from '@payments-api/domain/refund/refund';
import { aContext, aPayin } from '../payment-events';
import { aPayer } from './payer-repository.suite';
import { anAdmin, type SessionStorage } from './session-storage.suite';

const at = (ms: number) => new Date(Date.parse('2026-12-25T10:00:00.000Z') + ms);

export const aRefund = (
  payin: Payin,
  { id: accountId, email }: AdminAccount,
  changes: Partial<NewRefund> = {},
): Refund =>
  requestRefund({
    id: RefundId.parse(`ref_${randomBytes(6).toString('hex')}`),
    payinId: payin.id,
    amount: Money.create(1000, payin.amount.currency),
    requestKey: randomUUID(),
    requestedBy: { accountId, email },
    requestId: randomUUID(),
    createdAt: at(0),
    ...changes,
  });

// One suite for the port RefundRepository and the lock of a pay-in, against memory (unit) and PostgreSQL (persistence).
export function refundRepositorySuite(test: typeof baseTest, adapter: string, storage: () => SessionStorage) {
  const inUnit = <T>(work: (stores: { refunds: RefundRepository; payins: PayinRepository }) => Promise<T>) =>
    storage().unitOfWork.run(work);
  /** A pay-in of 25.00 EUR that has succeeded, and an admin. */
  const setUp = async () => {
    const admin = anAdmin();
    const payin = aPayin((await storage().payers.save(aPayer())).id);
    const paid = settlePayin(payin, { status: 'SUCCEEDED' }, payin.createdAt);
    await storage().unitOfWork.run(async ({ accounts, payins }) => {
      await accounts.create(admin);
      await payins.create(payin, aContext());
      await payins.changeStatus(paid, 'CREATED', aContext());
    });
    const store = async (changes: Partial<NewRefund> = {}) => {
      const refund = aRefund(paid, admin, changes);
      expect(await inUnit(({ refunds }) => refunds.create(refund))).toBe(true);
      return refund;
    };
    return { admin, paid, store };
  };
  const done = (refund: Refund) =>
    acknowledgeRefund(refund, { providerRefundId: `refund_m_${refund.id}`, result: { status: 'SUCCEEDED' } }, at(1));

  test.describe(`RefundRepository contract — ${adapter}`, () => {
    test('a refund is read back identical: by id, by request key, with those of its pay-in, the oldest first', async () => {
      const { paid, store } = await setUp();
      const second = await store({ createdAt: at(5) });
      const first = await store();
      expect(await inUnit(({ refunds }) => refunds.findById(first.id))).toEqual(first);
      expect(await inUnit(({ refunds }) => refunds.findByRequestKey(second.requestKey))).toEqual(second);
      expect(await inUnit(({ refunds }) => refunds.findByPayin(paid.id))).toEqual([first, second]);
      expect(await inUnit(({ refunds }) => refunds.findByRequestKey(randomUUID()))).toBeUndefined();
    });

    test('a request key already used, also by a simultaneous unit of work: false, nothing stored', async () => {
      const [{ store, paid }, other] = [await setUp(), await setUp()];
      const { requestKey } = await store();
      const again = aRefund(other.paid, other.admin, { requestKey });
      expect(await inUnit(({ refunds }) => refunds.create(again))).toBe(false);
      expect(await inUnit(({ refunds }) => refunds.findById(again.id))).toBeUndefined();
      const key = randomUUID();
      const both = [
        aRefund(paid, other.admin, { requestKey: key }),
        aRefund(other.paid, other.admin, { requestKey: key }),
      ];
      const created = await Promise.all(both.map(refund => inUnit(({ refunds }) => refunds.create(refund))));
      expect([...created].sort()).toEqual([false, true]);
    });

    test('a refund changes as long as it is CREATED: of two simultaneous results, one is stored', async () => {
      const { store } = await setUp();
      const refund = await store();
      const acknowledged = acknowledgeRefund(refund, { providerRefundId: `refund_m_${refund.id}` }, at(1));
      expect(await inUnit(({ refunds }) => refunds.update(acknowledged))).toBe(true);
      const ends = [
        done(acknowledged),
        acknowledgeRefund(
          acknowledged,
          { providerRefundId: `refund_m_${refund.id}`, result: { status: 'FAILED', failureCode: '101101' } },
          at(2),
        ),
      ];
      const stored = await Promise.all(ends.map(end => inUnit(({ refunds }) => refunds.update(end))));
      expect([...stored].sort()).toEqual([false, true]);
      expect(await inUnit(({ refunds }) => refunds.findById(refund.id))).toEqual(ends[stored.indexOf(true)]);
    });

    test('a refund and its result are undone with their unit of work', async () => {
      const { admin, paid, store } = await setUp();
      const [stored, never] = [await store(), aRefund(paid, admin)];
      const failed = inUnit(async ({ refunds }) => {
        await refunds.update(done(stored));
        await refunds.create(never);
        throw new Error('broken on purpose');
      });
      await expect(failed).rejects.toThrow('broken on purpose');
      expect(await inUnit(({ refunds }) => refunds.findByPayin(paid.id))).toEqual([stored]);
    });

    test('the refunded amount counts what succeeded only; the filter finds each status', async () => {
      const [{ paid, store }, other] = [await setUp(), await setUp()];
      await store();
      for (const cents of [300, 200]) {
        const refund = await store({ amount: Money.create(cents, 'EUR') });
        await inUnit(({ refunds }) => refunds.update(done(refund)));
      }
      const refunded = await inUnit(({ refunds }) => refunds.refundedCents([paid.id, other.paid.id]));
      expect([...refunded]).toEqual([[paid.id, 500]]);
      const find = (refundStatus: 'CREATED' | 'SUCCEEDED' | 'FAILED') =>
        inUnit(({ payins }) => payins.findPage({ id: paid.id, refundStatus }, { after: undefined, limit: 10 }));
      expect([await find('CREATED'), await find('SUCCEEDED'), await find('FAILED')]).toEqual([[paid], [paid], []]);
      const refused = await store();
      await inUnit(({ refunds }) => refunds.update(refuseRefund(refused, at(1))));
      expect(await find('FAILED')).toEqual([paid]);
    });

    test('a refund is found by the id of Mangopay', async () => {
      const { store } = await setUp();
      const known = acknowledgeRefund(await store(), { providerRefundId: `refund_m_${randomUUID()}` }, at(1));
      await inUnit(({ refunds }) => refunds.update(known));
      expect(await inUnit(({ refunds }) => refunds.findByProviderRefundId(known.providerRefundId!))).toEqual(known);
      expect(await inUnit(({ refunds }) => refunds.findByProviderRefundId('unknown'))).toBeUndefined();
    });

    test('one refund of Mangopay cannot be two of ours', async () => {
      const { store } = await setUp();
      const [first, second] = [done(await store()), await store()];
      await inUnit(({ refunds }) => refunds.update(first));
      const stolen = { ...done(second), providerRefundId: first.providerRefundId! };
      await expect(inUnit(({ refunds }) => refunds.update(stolen))).rejects.toThrow();
      expect(await inUnit(({ refunds }) => refunds.findById(second.id))).toEqual(second);
    });

    test('the id of Mangopay is stored once: a change that has another one, or none, is not stored', async () => {
      const { store } = await setUp();
      const refund = await store();
      const known = acknowledgeRefund(refund, { providerRefundId: `refund_m_${refund.id}` }, at(1));
      await inUnit(({ refunds }) => refunds.update(known));
      const other = acknowledgeRefund(
        refund,
        { providerRefundId: `refund_m_other_${refund.id}`, result: { status: 'SUCCEEDED' } },
        at(2),
      );
      // both were made from the refund as it was before Mangopay gave its id
      for (const late of [other, refuseRefund(refund, at(2))]) {
        expect(await inUnit(({ refunds }) => refunds.update(late))).toBe(false);
      }
      expect(await inUnit(({ refunds }) => refunds.findById(refund.id))).toEqual(known);
      expect(await inUnit(({ refunds }) => refunds.update(done(refund)))).toBe(true);
    });

    test('refunds without a result: older ones only when Mangopay has given an id; by date then id, page after page', async () => {
      // years of its own: with PostgreSQL the other tests leave refunds in the same table
      const then = (ms: number) => new Date(Date.UTC(2001, 0, 1) + ms);
      const { store } = await setUp();
      const lost = async (ms: number) => store({ createdAt: then(ms) });
      const known = async (ms: number) => {
        const refund = await lost(ms);
        const acknowledged = acknowledgeRefund(refund, { providerRefundId: `refund_m_${refund.id}` }, then(ms));
        await inUnit(({ refunds }) => refunds.update(acknowledged));
        return acknowledged;
      };
      await known(9);
      const oldest = await known(10);
      await lost(19);
      const [first, twin] = [await lost(20), await lost(20)].sort((a, b) => (a.id < b.id ? -1 : 1));
      const last = await known(30);
      await lost(31);
      const window = { readFrom: then(10), askedFrom: then(20), to: then(30), limit: 2 };
      const page = (after?: Refund) => inUnit(({ refunds }) => refunds.findUnsettled({ ...window, after }));
      expect(await page()).toEqual([oldest, first]);
      expect(await page(first)).toEqual([twin, last]);
      expect(await page(last)).toEqual([]);
      expect(await inUnit(({ refunds }) => refunds.countAbandoned(window))).toBe(2);
      await inUnit(({ refunds }) => refunds.update(refuseRefund(first!, then(40))));
      expect(await page()).toEqual([oldest, twin]);
    });

    test('20 simultaneous refunds of 2.00 on 25.00, each checked under the lock of the pay-in: 12 are stored', async () => {
      const { admin, paid } = await setUp();
      const reserve = () =>
        inUnit(async ({ payins, refunds }) => {
          const refund = aRefund(paid, admin, { amount: Money.create(200, 'EUR') });
          const payin = await payins.lock(paid.id);
          if (!payin || refundObstacle(payin, await refunds.findByPayin(paid.id), refund.amount)) return false;
          return refunds.create(refund);
        });
      const stored = await Promise.all(Array.from({ length: 20 }, reserve));
      expect(stored.filter(Boolean)).toHaveLength(12);
      expect(await inUnit(({ refunds }) => refunds.findByPayin(paid.id))).toHaveLength(12);
      expect(await inUnit(({ payins }) => payins.lock(aPayin(paid.payerId).id))).toBeUndefined();
    });
  });
}
