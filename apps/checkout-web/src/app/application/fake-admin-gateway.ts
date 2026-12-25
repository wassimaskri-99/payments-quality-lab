import type { Dashboard } from '../domain/dashboard';
import type { Payer } from '../domain/payer';
import type { PaymentFilters } from '../domain/payment-filters';
import { leftToRefund, type PaymentRecord, type Refund } from '../domain/refund';
import type { AdminGateway, PaymentWithPayer, Period, RefundOrder } from './admin-gateway';
import { FAKE_DATE, FakeAnswers, pageOf } from './fake-gateway';
import { PaymentsFailure } from './payments-gateway';
import type { Page } from '../domain/page';

export const aRecord = (id: string, amountInCents = 2500): PaymentRecord => ({
  payment: {
    id,
    payerId: 'usr_000000000001',
    amountInCents,
    currency: 'EUR',
    status: 'SUCCEEDED',
    redirectUrl: `https://pay/${id}`,
    refundedInCents: 0,
    createdAt: FAKE_DATE,
    updatedAt: FAKE_DATE,
  },
  payer: {
    id: 'usr_000000000001',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    createdAt: FAKE_DATE,
  },
  refunds: [],
});

/** Fake for the tests: one refund for one key, never more than the payment. */
export class FakeAdminGateway extends FakeAnswers implements AdminGateway {
  readonly keys: string[] = [];
  readonly searches: PaymentFilters[] = [];
  readonly sizes: (number | undefined)[] = [];
  readonly periods: Period[] = [];
  private readonly records: Map<string, PaymentRecord>;
  private readonly refunds = new Map<string, Refund>();
  /** The next refund is recorded, and its answer is lost on the way. */
  loseNextAnswer = false;

  constructor(...records: PaymentRecord[]) {
    super();
    this.records = new Map(records.map(record => [record.payment.id, record]));
  }

  searchPayments(filters: PaymentFilters, after?: string, size?: number): Promise<Page<PaymentWithPayer>> {
    this.searches.push(filters);
    this.sizes.push(size);
    return this.answer(() => pageOf([...this.records.values()], after));
  }

  readPayment(paymentId: string): Promise<PaymentRecord> {
    return this.answer(() => this.record(paymentId));
  }

  refund(order: RefundOrder, idempotencyKey: string): Promise<Refund> {
    this.keys.push(idempotencyKey);
    return this.answer(() => {
      const refund = this.refunds.get(idempotencyKey) ?? this.newRefund(order, idempotencyKey);
      if (!this.loseNextAnswer) return refund;
      this.loseNextAnswer = false;
      throw new PaymentsFailure('unreachable');
    });
  }

  listPayers(payerId: string | undefined, after?: string): Promise<Page<Payer>> {
    const payers = [...this.records.values()].map(({ payer }) => payer);
    return this.answer(() =>
      pageOf(
        payers.filter(({ id }) => payerId === undefined || id === payerId),
        after,
      ),
    );
  }

  readDashboard(period: Period): Promise<Dashboard> {
    this.periods.push(period);
    const none = { count: 0, abandoned: 0 };
    const dates = { from: period.from.toISOString(), to: period.to.toISOString() };
    const empty = { totals: [], failureRate: undefined, ledger: undefined, alerts: [] };
    return this.answer(() => ({ ...dates, ...empty, payments: none, refunds: none }));
  }

  private record(paymentId: string): PaymentRecord {
    const record = this.records.get(paymentId);
    if (!record) throw new PaymentsFailure('notFound');
    return record;
  }

  private newRefund({ paymentId, amountInCents, currency }: RefundOrder, key: string): Refund {
    const record = this.record(paymentId);
    if (amountInCents > leftToRefund(record)) throw new PaymentsFailure('aboveLeft');
    const id = `ref_00000000000${this.refunds.size + 1}`;
    const asked = { requestedBy: 'admin@example.com', createdAt: FAKE_DATE };
    const refund: Refund = { id, amountInCents, currency, status: 'SUCCEEDED', ...asked };
    this.refunds.set(key, refund);
    this.records.set(paymentId, { ...record, refunds: [...record.refunds, refund] });
    return refund;
  }
}
