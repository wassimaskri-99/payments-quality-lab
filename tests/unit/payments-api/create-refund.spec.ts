import { expect, test } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { ProviderFailure } from '@payments-api/application/ports/payment-provider';
import { CreateRefund } from '@payments-api/application/use-cases/create-refund';
import { GetPayinDetails } from '@payments-api/application/use-cases/get-payin-details';
import { SendRefund } from '@payments-api/application/use-cases/send-refund';
import { settlePayin, type PayinOutcome } from '@payments-api/domain/payin/payin';
import {
  acknowledgeRefund,
  refundObstacle,
  RefundId,
  type Refund,
  refuseRefund,
} from '@payments-api/domain/refund/refund';
import { Money } from '@payments-api/domain/payin/value-objects';
import type { DomainError } from '@payments-api/domain/shared/domain-error';
import { aContext, aPayin } from '@support/payment-events';
import { aPayer } from '@support/suites/payer-repository.suite';
import { aRefund } from '@support/suites/refund-repository.suite';
import { anAdmin } from '@support/suites/session-storage.suite';
import { context, failure, FakeRefundProvider, fixedClock, inMemoryStores, sequentialIds } from './fakes';

const KEY = '6f1c2a54-0d7e-4c1b-9b8e-1f2a3b4c5d6e';
const NOW = '2026-12-25T15:00:00.000Z';

/** A pay-in of 25.00 EUR in the real in-memory storage; only Mangopay is a fake. */
async function setUp(outcome: PayinOutcome | undefined = { status: 'SUCCEEDED' }, enabled = true) {
  const { payers, unitOfWork } = inMemoryStores();
  const provider = new FakeRefundProvider();
  const payer = await payers.save(aPayer());
  const newPayin = async () => {
    const payin = aPayin(payer.id);
    await unitOfWork.run(async ({ payins }) => {
      await payins.create(payin, aContext());
      if (outcome) await payins.changeStatus(settlePayin(payin, outcome, payin.createdAt), 'CREATED', aContext());
    });
    return payin;
  };
  const payin = await newPayin();
  const admin = anAdmin();
  const unknown: string[] = [];
  const clock = fixedClock(NOW);
  const createRefund = new CreateRefund({
    enabled,
    unitOfWork,
    sendRefund: new SendRefund({ provider, unitOfWork, payers, clock }),
    clock,
    ids: sequentialIds(),
    onUnknownResult: ({ id }, { code }) => void unknown.push(`${id} ${code}`),
  });
  let keys = 0;
  /** Another key each time, unless one is given. */
  const refund = (value: number, changes: { key?: string | undefined; payinId?: string; currency?: string } = {}) =>
    createRefund.execute(
      {
        payinId: changes.payinId ?? payin.id,
        amount: { value, currency: changes.currency ?? 'EUR' },
        idempotencyKey: 'key' in changes ? changes.key : `${KEY}-${++keys}`,
        requestedBy: { accountId: admin.id, email: admin.email },
      },
      context(),
    );
  const details = () => new GetPayinDetails({ unitOfWork, payers }).execute(payin.id);
  return { unitOfWork, payer, payin, newPayin, admin, provider, unknown, refund, details };
}

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (e: unknown) => (e instanceof ApplicationError ? e.code : (e as DomainError).rule),
  );

test.describe('CreateRefund use case (unit, fake provider)', () => {
  test('refunds closed on this environment: FORBIDDEN, nothing is stored and Mangopay is not asked', async () => {
    const { provider, refund, details } = await setUp({ status: 'SUCCEEDED' }, false);
    await expect(refund(1000)).rejects.toMatchObject({ code: 'FORBIDDEN', message: /closed on this environment/ });
    expect(provider.asked).toEqual([]);
    expect((await details()).refunds).toEqual([]);
  });

  test('stores the refund, asks Mangopay with our id, and tells the result; the pay-in shows it', async () => {
    const { payer, payin, admin, provider, refund, details } = await setUp();
    const { refund: made, replayed } = await refund(1000);
    expect(replayed).toBe(false);
    expect(made).toEqual({
      id: 'ref_000000000001',
      payinId: payin.id,
      amount: { value: 1000, currency: 'EUR' },
      status: 'SUCCEEDED',
      providerRefundId: 'refund_m_1',
      requestedBy: { accountId: admin.id, email: admin.email },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const { providerUserId } = payer;
    const amount = made.amount;
    expect(provider.asked).toEqual([
      { refundId: made.id, providerPayinId: payin.providerPayinId, providerUserId, amount },
    ]);
    const shown = await details();
    expect(shown.refunds).toEqual([made]);
    expect(shown.payin).toMatchObject({
      status: 'SUCCEEDED',
      refundedAmount: { value: 1000, currency: 'EUR' },
      updatedAt: payin.updatedAt.toISOString(), // the date of the receipt
    });
  });

  test('the refund is stored before Mangopay is asked, and its amount reserved meanwhile', async () => {
    const { provider, refund, details } = await setUp();
    provider.onAsk = async () => {
      provider.onAsk = undefined;
      expect((await details()).refunds).toMatchObject([{ status: 'CREATED', amount: { value: 2000 } }]);
      expect(await codeOf(refund(501))).toBe('REFUND_EXCEEDS_PAYIN');
    };
    expect((await refund(2000)).refund.status).toBe('SUCCEEDED');
    expect(provider.asked).toHaveLength(1);
  });

  test('until the last cent, and not one more', async () => {
    const { refund, provider } = await setUp();
    await refund(2499);
    expect(await codeOf(refund(2))).toBe('REFUND_EXCEEDS_PAYIN');
    expect((await refund(1)).refund.status).toBe('SUCCEEDED');
    expect(await codeOf(refund(1))).toBe('REFUND_EXCEEDS_PAYIN');
    expect(provider.asked).toHaveLength(2);
  });

  test('20 simultaneous refunds of 2.00 on 25.00: 12 are made, never more than the pay-in', async () => {
    const { refund, provider, details } = await setUp();
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => codeOf(refund(200))));
    expect(outcomes.filter(o => o === 'no error')).toHaveLength(12);
    expect(outcomes.filter(o => o === 'REFUND_EXCEEDS_PAYIN')).toHaveLength(8);
    expect(provider.made.size).toBe(12);
    expect((await details()).payin.refundedAmount).toEqual({ value: 2400, currency: 'EUR' });
  });

  test('same key, same request, also at the same moment: one refund, one call; as it is now', async () => {
    const { refund, provider } = await setUp();
    const both = await Promise.all([refund(1000, { key: KEY }), refund(1000, { key: KEY })]);
    expect(both.map(r => r.replayed).sort()).toEqual([false, true]);
    expect(new Set(both.map(r => r.refund.id)).size).toBe(1);
    expect(await refund(1000, { key: KEY })).toMatchObject({ replayed: true, refund: { status: 'SUCCEEDED' } });
    expect(provider.asked).toHaveLength(1);
  });

  test('same key, another amount, currency or pay-in: IDEMPOTENCY_KEY_REUSED', async () => {
    const { refund, provider, newPayin } = await setUp();
    await refund(1000, { key: KEY });
    const other = await newPayin();
    for (const work of [
      () => refund(1001, { key: KEY }),
      () => refund(1000, { key: KEY, currency: 'USD' }),
      () => refund(1000, { key: KEY, payinId: other.id }),
      () => refund(1000, { key: KEY, payinId: 'pay_unknown00000' }),
    ]) {
      expect(await codeOf(work())).toBe('IDEMPOTENCY_KEY_REUSED');
    }
    expect(provider.asked).toHaveLength(1);
  });

  test('one key for two pay-ins at the same moment: one refund, the other request is refused', async () => {
    const { refund, provider, newPayin } = await setUp();
    const { id: payinId } = await newPayin();
    const outcomes = [codeOf(refund(100, { key: KEY })), codeOf(refund(100, { key: KEY, payinId }))];
    expect((await Promise.all(outcomes)).sort()).toEqual(['IDEMPOTENCY_KEY_REUSED', 'no error']);
    expect(provider.asked).toHaveLength(1);
  });

  for (const [what, outcome] of [
    ['still running', undefined],
    ['failed', { status: 'FAILED' }],
  ] as const) {
    test(`a pay-in ${what}: PAYIN_NOT_REFUNDABLE`, async () => {
      const { payin, unitOfWork, payer, refund, provider } = await setUp(outcome ?? { status: 'FAILED' });
      const running = aPayin(payer.id);
      await unitOfWork.run(({ payins }) => payins.create(running, aContext()));
      const refused = refund(1, { payinId: outcome ? payin.id : running.id });
      await expect(refused).rejects.toMatchObject({
        code: 'PAYIN_NOT_REFUNDABLE',
        message: 'This pay-in has not succeeded: there is nothing to refund',
      });
      expect(provider.asked).toEqual([]);
    });
  }

  for (const [what, value, changes, code] of [
    ['no key', 1, { key: undefined }, 'IDEMPOTENCY_KEY_REQUIRED'],
    ['an unknown pay-in', 1, { payinId: 'pay_unknown00000' }, 'NOT_FOUND'],
    ['a malformed pay-in id', 1, { payinId: 'x' }, 'NOT_FOUND'],
    ['nothing', 0, {}, 'money-amount'],
    ['another currency', 1, { currency: 'USD' }, 'REFUND_EXCEEDS_PAYIN'],
    ['more than the pay-in', 2501, {}, 'REFUND_EXCEEDS_PAYIN'],
  ] as const) {
    test(`${what}: ${code}, Mangopay is not asked, nothing is stored`, async () => {
      const { refund, provider, details } = await setUp();
      expect(await codeOf(refund(value, changes))).toBe(code);
      expect(provider.asked).toEqual([]);
      expect((await details()).refunds).toEqual([]);
    });
  }

  test('the refusals say why', async () => {
    const { refund } = await setUp();
    await expect(refund(2501)).rejects.toThrow(
      'More than what is left of this pay-in, refunds without a result included, or another currency',
    );
    await expect(refund(1, { payinId: 'x' })).rejects.toThrow('Pay-in not found');
  });

  for (const kind of ['TIMEOUT', 'UNAVAILABLE'] as const) {
    test(`Mangopay ${kind}: nobody knows, so the refund stays CREATED and its amount reserved; it is told`, async () => {
      const { refund, provider, unknown, details } = await setUp();
      provider.loseAnswerWith = failure(kind);
      const { refund: made } = await refund(2000, { key: KEY });
      expect(made).toMatchObject({ status: 'CREATED' });
      expect(made).not.toHaveProperty('providerRefundId');
      expect(unknown).toEqual([`${made.id} PROVIDER_${kind}`]);
      expect((await details()).payin).not.toHaveProperty('refundedAmount');

      provider.loseAnswerWith = undefined;
      expect(await codeOf(refund(501))).toBe('REFUND_EXCEEDS_PAYIN');
      expect(await refund(2000, { key: KEY })).toEqual({ refund: made, replayed: true });
      expect(provider.asked).toHaveLength(1); // the admin who tries again asks nothing more
    });
  }

  test('Mangopay refuses the request: FAILED without an id, and its amount is free again', async () => {
    const { refund, provider, unknown } = await setUp();
    provider.refuseWith = new ProviderFailure('REJECTED', 'refused', 1, 400);
    const { refund: refused } = await refund(2500);
    expect(refused.status).toBe('FAILED');
    expect(refused).not.toHaveProperty('providerRefundId');
    expect(refused).not.toHaveProperty('failureCode');
    expect(unknown).toEqual([]);
    provider.refuseWith = undefined;
    expect((await refund(2500)).refund.status).toBe('SUCCEEDED');
  });

  test('Mangopay takes the refund and it fails: FAILED with its code, and its amount is free again', async () => {
    const { refund, provider, details } = await setUp();
    provider.result = { status: 'FAILED', failureCode: '101101' };
    expect((await refund(2500)).refund).toMatchObject({ status: 'FAILED', failureCode: '101101' });
    provider.result = undefined; // Mangopay is still working
    expect((await refund(2500)).refund).toMatchObject({ status: 'CREATED', providerRefundId: 'refund_m_2' });
    expect((await details()).refunds.map(r => r.status)).toEqual(['FAILED', 'CREATED']);
    expect(await codeOf(refund(1))).toBe('REFUND_EXCEEDS_PAYIN');
  });

  test('ended by somebody else while Mangopay answered: what is stored wins', async () => {
    const { unitOfWork, payin, refund, provider } = await setUp();
    provider.onAsk = () =>
      unitOfWork.run(async ({ refunds }) => {
        const [running] = await refunds.findByPayin(payin.id);
        await refunds.update(refuseRefund(running!, new Date(NOW)));
      });
    expect((await refund(100)).refund.status).toBe('FAILED');
  });

  test('a bug is not an unknown result: the error goes up', async () => {
    const { refund, provider } = await setUp();
    provider.onAsk = () => Promise.reject(new Error('bug'));
    await expect(refund(100)).rejects.toThrow('bug');
  });
});

test.describe('Refund (unit)', () => {
  const payin = settlePayin(aPayin(aPayer().id), { status: 'SUCCEEDED' }, new Date(NOW));
  const running = aRefund(payin, anAdmin());
  const made = { providerRefundId: 'refund_m_1' };
  const at = new Date(NOW);
  const ruleOf = (work: () => Refund) => {
    try {
      return work().status;
    } catch (error) {
      return `${(error as DomainError).rule}: ${(error as DomainError).message}`;
    }
  };

  test('SUCCEEDED and FAILED are final', () => {
    const ended = [
      acknowledgeRefund(running, { ...made, result: { status: 'SUCCEEDED' } }, at),
      refuseRefund(running, at),
    ];
    for (const refund of ended) {
      const rule = `refund-transition: A refund that is ${refund.status} does not change`;
      expect(ruleOf(() => refuseRefund(refund, at))).toBe(rule);
      expect(ruleOf(() => acknowledgeRefund(refund, made, at))).toBe(rule);
    }
  });

  test('the id of Mangopay never changes', () => {
    const known = acknowledgeRefund(running, made, at);
    expect(known).toEqual({ ...running, ...made, updatedAt: at });
    expect(ruleOf(() => acknowledgeRefund(known, { ...made, result: { status: 'SUCCEEDED' } }, at))).toBe('SUCCEEDED');
    expect(ruleOf(() => acknowledgeRefund(known, { providerRefundId: 'refund_m_2' }, at))).toBe(
      'refund-provider-id: A refund cannot become another refund of the provider',
    );
  });

  for (const [failureCode, outcome] of [
    ['101101', 'FAILED'],
    [undefined, 'FAILED'],
    ['10110', 'refund-failure-code: A failure code has 6 digits'],
    ['1011011', 'refund-failure-code: A failure code has 6 digits'],
  ] as const) {
    test(`failure code ${failureCode}: ${outcome}`, () => {
      const result = { status: 'FAILED', ...(failureCode ? { failureCode } : {}) } as const;
      expect(ruleOf(() => acknowledgeRefund(running, { ...made, result }, at))).toBe(outcome);
    });
  }

  test('what is left: refunds without a result count, those that failed do not', () => {
    const others = [running, refuseRefund(running, at)]; // 10.00 reserved of 25.00
    expect(refundObstacle(payin, others, Money.create(1500, 'EUR'))).toBeUndefined();
    expect(refundObstacle(payin, others, Money.create(1501, 'EUR'))).toBe('REFUND_EXCEEDS_PAYIN');
  });

  for (const id of ['ref_0123456789a', 'ref_0123456789abc', 'xref_0123456789ab', 'pay_0123456789ab']) {
    test(`${id} is not a refund id`, () => expect(() => RefundId.parse(id)).toThrow('Invalid refund id'));
  }
});
