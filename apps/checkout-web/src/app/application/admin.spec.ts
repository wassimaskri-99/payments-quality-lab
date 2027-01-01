import type { RefundOrder } from './admin-gateway';
import { ListPayers, ReadDashboard, ReadPaymentRecord, SearchPayments } from './admin-reads';
import { aRecord, FakeAdminGateway } from './fake-admin-gateway';
import { FakeIntentions } from './fake-gateway';
import { PaymentsFailure } from './payments-gateway';
import { RefundPayment } from './refund-payment';

const order: RefundOrder = { paymentId: 'pay_1', amountInCents: 1000, currency: 'EUR' };

function setUp() {
  const gateway = new FakeAdminGateway(aRecord('pay_1'), aRecord('pay_2'), aRecord('pay_3'));
  const intentions = new FakeIntentions();
  let keys = 0;
  const newPage = () => new RefundPayment(gateway, intentions, () => `key-${++keys}`);
  const refunds = async () => (await gateway.readPayment('pay_1')).refunds;
  return { gateway, intentions, newPage, refundPayment: newPage(), refunds };
}

describe('RefundPayment', () => {
  it('records a refund, then the same amount again is another one', async () => {
    const { gateway, refundPayment, refunds } = setUp();
    expect(await refundPayment.execute(order, [])).toMatchObject({ kind: 'recorded', refund: { amountInCents: 1000 } });
    expect(await refundPayment.execute(order, await refunds())).toMatchObject({ kind: 'recorded' });
    expect(gateway.keys).toEqual(['key-1', 'key-2']);
    expect(await refunds()).toHaveLength(2);
  });

  it('two clicks at once: one refund', async () => {
    const { refundPayment, refunds } = setUp();
    await Promise.all([refundPayment.execute(order, []), refundPayment.execute(order, [])]);
    expect(await refunds()).toHaveLength(1);
  });

  it('a lost answer, then a new try, even from a reloaded page: one refund', async () => {
    const { gateway, newPage, refundPayment, refunds } = setUp();
    gateway.loseNextAnswer = true;
    expect(await refundPayment.execute(order, [])).toMatchObject({ kind: 'failed', failure: { kind: 'unreachable' } });
    const reloaded = newPage();
    expect(reloaded.unanswered('pay_1')).toBe(1000);
    expect(reloaded.unanswered('pay_2')).toBeUndefined();
    expect(await reloaded.execute(order, [])).toMatchObject({ kind: 'recorded' });
    expect(reloaded.unanswered('pay_1')).toBeUndefined();
    expect(gateway.keys).toEqual(['key-1', 'key-1']);
    expect(await refunds()).toHaveLength(1);
  });

  it('a new try after the refund was seen on the page: told as already recorded, nothing more is given back', async () => {
    const { gateway, refundPayment, refunds } = setUp();
    gateway.loseNextAnswer = true;
    await refundPayment.execute(order, []);
    expect(await refundPayment.execute(order, await refunds())).toMatchObject({ kind: 'alreadyRecorded' });
    expect(await refunds()).toHaveLength(1);
  });

  it.each(['unreachable', 'unavailable', 'busy', 'signedOut', 'forbidden', 'tooManyAttempts'] as const)(
    '%s: there may be a refund, same key',
    async kind => {
      const { gateway, refundPayment } = setUp();
      gateway.failNext(new PaymentsFailure(kind));
      await refundPayment.execute(order, []);
      await refundPayment.execute(order, []);
      expect(gateway.keys).toEqual(['key-1', 'key-1']);
    },
  );

  it.each(['refused', 'notFound', 'notRefundable', 'aboveLeft', 'keyReused'] as const)(
    '%s: there is no refund, a new key',
    async kind => {
      const { gateway, intentions, refundPayment } = setUp();
      gateway.failNext(new PaymentsFailure(kind));
      await refundPayment.execute(order, []);
      expect(intentions.read()).toEqual([]);
      await refundPayment.execute(order, []);
      expect(gateway.keys).toEqual(['key-1', 'key-2']);
    },
  );

  it.each([
    ['another amount', { ...order, amountInCents: 500 }],
    ['another payment', { ...order, paymentId: 'pay_2' }],
  ])('%s is another intention', async (_, other) => {
    const { gateway, refundPayment } = setUp();
    gateway.failNext(new PaymentsFailure('unreachable'));
    await refundPayment.execute(order, []);
    await refundPayment.execute(other, []);
    await refundPayment.execute(order, []);
    expect(gateway.keys).toEqual(['key-1', 'key-2', 'key-1']);
  });

  it('keeps the 50 latest intentions, and no more', async () => {
    const { gateway, intentions, refundPayment } = setUp();
    for (let amountInCents = 1; amountInCents <= 51; amountInCents++) {
      gateway.failNext(new PaymentsFailure('unreachable'));
      await refundPayment.execute({ ...order, amountInCents }, []);
    }
    expect(intentions.read()).toHaveLength(50);
    expect(intentions.read()[0]?.amountInCents).toBe(2);
    expect(refundPayment.unanswered('pay_1')).toBe(51);
  });
});

describe('what an admin reads', () => {
  it('payments that match filters, page after page', async () => {
    const { gateway } = setUp();
    const searchPayments = new SearchPayments(gateway);
    const first = await searchPayments.execute({ status: 'SUCCEEDED' });
    expect(first).toMatchObject({ kind: 'done', value: { items: [{ payment: { id: 'pay_1' } }, {}] } });
    const next = first.kind === 'done' ? first.value.next : undefined;
    const last = await searchPayments.execute({ status: 'SUCCEEDED' }, next);
    expect(last).toMatchObject({ value: { items: [{ payment: { id: 'pay_3' } }], next: undefined } });
    expect(gateway.searches).toEqual([{ status: 'SUCCEEDED' }, { status: 'SUCCEEDED' }]);
  });

  it('one payment, and the failure when there is none', async () => {
    const { gateway } = setUp();
    const read = new ReadPaymentRecord(gateway);
    expect(await read.execute('pay_2')).toMatchObject({ kind: 'done', value: { payment: { id: 'pay_2' } } });
    expect(await read.execute('pay_9')).toMatchObject({ kind: 'failed', failure: { kind: 'notFound' } });
  });

  it('the payers, or one of them', async () => {
    const { gateway } = setUp();
    const listPayers = new ListPayers(gateway);
    expect(await listPayers.execute(undefined)).toMatchObject({ value: { items: [{ firstName: 'Ada' }, {}] } });
    expect(await listPayers.execute('usr_none')).toMatchObject({ value: { items: [] } });
  });

  it('the dashboard of the last 7 days, until now', async () => {
    const { gateway } = setUp();
    await new ReadDashboard(gateway, () => new Date('2026-12-25T10:00:00.000Z')).execute(7);
    expect(gateway.periods).toEqual([
      { from: new Date('2026-12-18T10:00:00.000Z'), to: new Date('2026-12-25T10:00:00.000Z') },
    ]);
  });
});
