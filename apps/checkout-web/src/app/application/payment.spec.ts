import type { Payment } from '../domain/payment';
import { FakeAttempts, FakeGateway } from './fake-gateway';
import { FollowPayment, type PaymentView } from './follow-payment';
import { PaymentsFailure } from './payments-gateway';
import { StartPayment } from './start-payment';

const PAYER = 'usr_000000000001';
const RETURN_URL = 'https://shop.example.com/paiements/retour';
const startedAt = (paymentId: string) => ({ kind: 'started', paymentId, redirectUrl: `https://pay/${paymentId}` });
const FIRST = startedAt('pay_000000000001');
const SECOND = startedAt('pay_000000000002');
const THIRD = startedAt('pay_000000000003');

function setUp() {
  const gateway = new FakeGateway();
  const attempts = new FakeAttempts();
  const pauses: number[] = [];
  let keys = 0;
  let onPause: () => void = () => undefined;
  const wait = (ms: number) => {
    pauses.push(ms);
    onPause();
    return Promise.resolve();
  };
  const startPayment = new StartPayment(gateway, attempts, () => `key-${++keys}`, RETURN_URL);
  const followPayment = new FollowPayment(gateway, attempts, wait);
  const follow = async (id: string) => {
    const views: PaymentView[] = [];
    for await (const view of followPayment.execute(id)) views.push(view);
    return views;
  };
  const settle = (id: string, status: Payment['status'], failureCode?: string) =>
    gateway.settle(id, { status, failureCode });
  return { gateway, attempts, pauses, startPayment, follow, settle, during: (work: () => void) => (onPause = work) };
}

describe('StartPayment', () => {
  it('starts the payment and gives the page to go to', async () => {
    const { gateway, startPayment } = setUp();
    expect(startPayment.paymentInProgress()).toBeUndefined();
    expect(await startPayment.execute(PAYER, '25,00')).toEqual(FIRST);
    expect(gateway.orders).toEqual([{ payerId: PAYER, amountInCents: 2500, returnUrl: RETURN_URL }]);
    expect(startPayment.paymentInProgress()).toBe('pay_000000000001');
  });

  it('calls nobody for an amount that cannot be accepted', async () => {
    const { gateway, startPayment } = setUp();
    expect(await startPayment.execute(PAYER, '0')).toEqual({ kind: 'invalid', problem: 'tooSmall' });
    expect(gateway.keys).toEqual([]);
  });

  it('sends the same key again after a lost answer, even from a reloaded page', async () => {
    const { gateway, attempts, startPayment } = setUp();
    const failure = new PaymentsFailure('unreachable');
    gateway.failNext(failure);
    expect(await startPayment.execute(PAYER, '25')).toEqual({ kind: 'failed', failure });
    const reloaded = new StartPayment(gateway, attempts, () => 'other-key', RETURN_URL);
    expect(await reloaded.execute(PAYER, '25,00')).toEqual(FIRST);
    expect(gateway.keys).toEqual(['key-1', 'key-1']);
  });

  it('Mangopay refused or was down: a new key, because it can keep answering the same error to the first one', async () => {
    const { gateway, startPayment } = setUp();
    for (const kind of ['unavailable', 'refused'] as const) {
      gateway.failNext(new PaymentsFailure(kind));
      await startPayment.execute(PAYER, '25');
    }
    expect(await startPayment.execute(PAYER, '25')).toEqual(FIRST);
    expect(gateway.keys).toEqual(['key-1', 'key-2', 'key-3']);
  });

  it.each(['unreachable', 'busy', 'signedOut', 'tooManyAttempts'] as const)(
    '%s: the first request may still give a payment, same key',
    async kind => {
      const { gateway, startPayment } = setUp();
      gateway.failNext(new PaymentsFailure(kind));
      await startPayment.execute(PAYER, '25');
      await startPayment.execute(PAYER, '25');
      expect(gateway.keys).toEqual(['key-1', 'key-1']);
    },
  );

  it('a payment that cannot be read is not forgotten', async () => {
    const { gateway, startPayment } = setUp();
    await startPayment.execute(PAYER, '25');
    gateway.failNext(new PaymentsFailure('unavailable'));
    expect(await startPayment.execute(PAYER, '25')).toMatchObject({ kind: 'failed' });
    expect(startPayment.paymentInProgress()).toBe('pay_000000000001');
  });

  it('"back" from the payment page, then pay again: the same payment goes on', async () => {
    const { gateway, startPayment } = setUp();
    await startPayment.execute(PAYER, '25');
    expect(await startPayment.execute(PAYER, '25')).toEqual(FIRST);
    expect(gateway.orders).toHaveLength(1);
  });

  it('"back" after having paid, then pay again: the payment made is shown, the money is not asked twice', async () => {
    const { gateway, startPayment, settle } = setUp();
    await startPayment.execute(PAYER, '25');
    settle('pay_000000000001', 'SUCCEEDED');
    expect(await startPayment.execute(PAYER, '25')).toEqual({ kind: 'alreadyPaid', paymentId: 'pay_000000000001' });
    expect(gateway.orders).toHaveLength(1);
  });

  it.each([
    ['another amount', PAYER, '30'],
    ['another payer', 'usr_000000000002', '25'],
  ])('%s is another payment', async (_, payerId, amount) => {
    const { gateway, startPayment } = setUp();
    await startPayment.execute(PAYER, '25');
    expect(await startPayment.execute(payerId, amount)).toEqual(SECOND);
    expect(gateway.keys).toEqual(['key-1', 'key-2']);
  });

  it('paid, then another amount begun and left, then the first amount again: the payment made is shown', async () => {
    const { gateway, startPayment, settle } = setUp();
    await startPayment.execute(PAYER, '25');
    settle('pay_000000000001', 'SUCCEEDED'); // the way back to the shop was lost: the person has not seen it
    await startPayment.execute(PAYER, '30');
    expect(await startPayment.execute(PAYER, '25')).toEqual({ kind: 'alreadyPaid', paymentId: 'pay_000000000001' });
    expect(gateway.orders).toHaveLength(2);
  });

  it('remembers the 10 latest payments, and no more', async () => {
    const { attempts, gateway, startPayment } = setUp();
    for (let euros = 1; euros <= 11; euros++) await startPayment.execute(PAYER, String(euros));
    expect(attempts.read().map(({ amountInCents }) => amountInCents / 100)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    await startPayment.execute(PAYER, '2');
    expect(gateway.orders).toHaveLength(11);
  });

  it.each(['notFound', 'refused'] as const)(
    'an attempt whose payment the API does not know (%s) is forgotten: a new payment',
    async kind => {
      const { gateway, attempts, startPayment } = setUp();
      attempts.write([{ payerId: PAYER, amountInCents: 2500, key: 'old-key', paymentId: 'pay_gone' }]);
      gateway.failNext(new PaymentsFailure(kind));
      expect(await startPayment.execute(PAYER, '25')).toEqual(FIRST);
      expect(gateway.keys).toEqual(['key-1']);
      expect(attempts.read()).toEqual([
        { payerId: PAYER, amountInCents: 2500, key: 'key-1', paymentId: 'pay_000000000001' },
      ]);
    },
  );

  it('a late answer completes its own attempt: the one begun since stays the latest', async () => {
    const { gateway, startPayment } = setUp();
    const release = gateway.holdNext();
    const late = startPayment.execute(PAYER, '25');
    expect(await startPayment.execute(PAYER, '30')).toEqual(FIRST);
    release();
    expect(await late).toEqual(SECOND);
    expect(startPayment.paymentInProgress()).toBe('pay_000000000001');
    expect(await startPayment.execute(PAYER, '25')).toEqual(SECOND);
    expect(gateway.orders).toHaveLength(2);
  });

  it('a late failure forgets its own attempt only', async () => {
    const { gateway, startPayment } = setUp();
    const release = gateway.holdNext(new PaymentsFailure('unavailable'));
    const late = startPayment.execute(PAYER, '25');
    await startPayment.execute(PAYER, '30');
    release();
    expect(await late).toMatchObject({ kind: 'failed' });
    expect(startPayment.paymentInProgress()).toBe('pay_000000000001');
    await startPayment.execute(PAYER, '25');
    expect(gateway.keys).toEqual(['key-1', 'key-2', 'key-3']);
  });

  it('a late answer to an attempt already replaced does not take its place back', async () => {
    const { gateway, attempts, startPayment } = setUp();
    const release = gateway.holdNext();
    const late = startPayment.execute(PAYER, '25');
    gateway.failNext(new PaymentsFailure('unavailable')); // the same request, sent again from the form: over
    await startPayment.execute(PAYER, '25');
    expect(await startPayment.execute(PAYER, '25')).toEqual(FIRST);
    release();
    await late;
    expect(attempts.read()).toMatchObject([{ key: 'key-2', paymentId: 'pay_000000000001' }]);
  });

  it('comes back from the payment whose page was opened last', async () => {
    const { startPayment } = setUp();
    await startPayment.execute(PAYER, '25');
    await startPayment.execute(PAYER, '30');
    await startPayment.execute(PAYER, '25');
    expect(startPayment.paymentInProgress()).toBe('pay_000000000002');
    startPayment.opened('pay_000000000001');
    expect(startPayment.paymentInProgress()).toBe('pay_000000000001');
    startPayment.opened('pay_unknown');
    expect(startPayment.paymentInProgress()).toBe('pay_000000000001');
  });

  it('a payment that never got an answer does not hide the one the person comes back from', async () => {
    const { gateway, startPayment } = setUp();
    await startPayment.execute(PAYER, '25');
    gateway.failNext(new PaymentsFailure('unreachable'));
    await startPayment.execute(PAYER, '30');
    expect(startPayment.paymentInProgress()).toBe('pay_000000000001');
  });

  it('after a payment that failed, the same amount is a new payment', async () => {
    const { startPayment, settle } = setUp();
    await startPayment.execute(PAYER, '25');
    settle('pay_000000000001', 'FAILED');
    expect(await startPayment.execute(PAYER, '25')).toEqual(SECOND);
  });

  it('takes a new key when the API says that this one was used for something else', async () => {
    const { gateway, startPayment } = setUp();
    gateway.failNext(new PaymentsFailure('keyReused'));
    await startPayment.execute(PAYER, '25');
    await startPayment.execute(PAYER, '25');
    expect(gateway.keys).toEqual(['key-1', 'key-2']);
  });
});

describe('FollowPayment', () => {
  it('waits for the result, then stops and lets the same amount be paid again', async () => {
    const { startPayment, follow, settle, during, pauses } = setUp();
    await startPayment.execute(PAYER, '25');
    during(() => pauses.length === 2 && settle('pay_000000000001', 'SUCCEEDED'));
    const views = await follow('pay_000000000001');
    expect(views.map(view => view.kind === 'found' && [view.payment.status, view.waiting])).toEqual([
      ['CREATED', true],
      ['CREATED', true],
      ['SUCCEEDED', false],
    ]);
    expect(pauses).toEqual([2000, 2000]);
    expect(await startPayment.execute(PAYER, '25')).toEqual(SECOND);
  });

  it('a payment is in progress until its result is shown', async () => {
    const { startPayment, follow, settle } = setUp();
    await startPayment.execute(PAYER, '25');
    settle('pay_000000000001', 'SUCCEEDED');
    expect(startPayment.isInProgress('pay_000000000001')).toBe(true);
    await follow('pay_000000000001');
    expect(startPayment.isInProgress('pay_000000000001')).toBe(false);
  });

  it('asks 10 times at most', async () => {
    const { gateway, startPayment, follow } = setUp();
    await startPayment.execute(PAYER, '25');
    const views = await follow('pay_000000000001');
    expect(gateway.paymentReads).toBe(10);
    expect(views.at(-1)).toMatchObject({ kind: 'found', waiting: false, payment: { status: 'CREATED' } });
  });

  it('stops at a failure, and keeps the payment of another tab in progress', async () => {
    const { startPayment, follow, settle } = setUp();
    await startPayment.execute(PAYER, '25');
    await startPayment.execute(PAYER, '30');
    settle('pay_000000000001', 'FAILED', '101101');
    await follow('pay_000000000001');
    expect(startPayment.paymentInProgress()).toBe('pay_000000000002');
    expect(await startPayment.execute(PAYER, '25')).toEqual(THIRD);
    expect(await follow('unknown')).toMatchObject([{ kind: 'failed', failure: { kind: 'notFound' } }]);
  });

  it('a read that fails does not end the wait: the payment stays on the page', async () => {
    const { gateway, startPayment, follow, settle, during, pauses } = setUp();
    await startPayment.execute(PAYER, '25');
    during(() => {
      if (pauses.length === 1) gateway.failNext(new PaymentsFailure('unavailable'), new PaymentsFailure('unreachable'));
      if (pauses.length === 3) settle('pay_000000000001', 'SUCCEEDED');
    });
    const views = await follow('pay_000000000001');
    expect(views.map(view => view.kind === 'found' && [view.payment.status, view.waiting])).toEqual([
      ['CREATED', true],
      ['CREATED', true],
      ['CREATED', true],
      ['SUCCEEDED', false],
    ]);
  });

  it('nothing to show yet: the failure is told at once', async () => {
    const { gateway, startPayment, follow } = setUp();
    await startPayment.execute(PAYER, '25');
    gateway.failNext(new PaymentsFailure('unavailable'));
    expect(await follow('pay_000000000001')).toMatchObject([{ kind: 'failed', failure: { kind: 'unavailable' } }]);
  });

  it('the last reads fail after a first one: the payment is shown as waiting for a new check', async () => {
    const { gateway, startPayment, follow, during, pauses } = setUp();
    await startPayment.execute(PAYER, '25');
    during(
      () =>
        pauses.length === 1 && gateway.failNext(...Array.from({ length: 9 }, () => new PaymentsFailure('unavailable'))),
    );
    expect((await follow('pay_000000000001')).at(-1)).toMatchObject({ kind: 'found', waiting: false });
  });
});
