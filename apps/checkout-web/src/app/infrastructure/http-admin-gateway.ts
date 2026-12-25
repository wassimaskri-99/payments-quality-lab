import type {
  AdminPayin,
  AdminPayinQuery,
  Dashboard as ApiDashboard,
  PaymentsClient,
  PayinWithPayer,
  Refund as ApiRefund,
  Total as ApiTotal,
} from '@checkout-client/client';
import type { AdminGateway, PaymentWithPayer, Period, RefundOrder } from '../application/admin-gateway';
import type { Page } from '../domain/page';

import type { Dashboard, Total } from '../domain/dashboard';
import type { Payer } from '../domain/payer';
import { type PaymentFilters, startOfDay } from '../domain/payment-filters';
import type { PaymentRecord, Refund } from '../domain/refund';
import { ApiCalls, toAmount, toPage, toPayer, toPayment } from './api-calls';

/** Adapter: the operations of an admin. */
export class HttpAdminGateway implements AdminGateway {
  constructor(
    private readonly client: PaymentsClient,
    private readonly calls = new ApiCalls(),
  ) {}

  searchPayments(filters: PaymentFilters, after?: string, size?: number): Promise<Page<PaymentWithPayer>> {
    const query = { ...toQuery(filters, after), ...(size !== undefined && { limit: String(size) }) };
    return this.calls.run(this.client.adminListPayins(query), toPage(withPayer));
  }

  readPayment(paymentId: string): Promise<PaymentRecord> {
    return this.calls.run(this.client.adminReadPayin(paymentId), toRecord);
  }

  refund({ paymentId, amountInCents, currency }: RefundOrder, idempotencyKey: string): Promise<Refund> {
    const amount = { value: amountInCents, currency };
    return this.calls.run(this.client.createRefund(paymentId, amount, idempotencyKey), toRefund);
  }

  listPayers(payerId: string | undefined, after?: string): Promise<Page<Payer>> {
    return this.calls.run(this.client.adminListPayers(given({ id: payerId, cursor: after })), toPage(toPayer));
  }

  readDashboard({ from, to }: Period): Promise<Dashboard> {
    const period = { from: from.toISOString(), to: to.toISOString() };
    return this.calls.run(this.client.adminDashboard(period), toDashboard);
  }
}

/** A parameter without a value is not sent: the API refuses an empty one. */
const given = <K extends string>(query: Readonly<Partial<Record<K, string | undefined>>>): Partial<Record<K, string>> =>
  Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined)) as Partial<Record<K, string>>;

function toQuery(filters: PaymentFilters, cursor: string | undefined): AdminPayinQuery {
  const { minInCents, maxInCents, fromDay, toDay, ...sentAsTheyAre } = filters;
  return given({
    ...sentAsTheyAre,
    minAmount: minInCents?.toString(),
    maxAmount: maxInCents?.toString(),
    createdFrom: fromDay && startOfDay(fromDay).toISOString(),
    // the API excludes this moment: the whole last day is in
    createdTo: toDay && startOfDay(toDay, 1).toISOString(),
    cursor,
  });
}

const withPayer = ({ payin, payer }: PayinWithPayer): PaymentWithPayer => ({
  payment: toPayment(payin),
  payer: toPayer(payer),
});

const toRefund = ({ id, amount, status, failureCode, requestedBy, createdAt }: ApiRefund): Refund => ({
  id,
  ...toAmount(amount),
  status,
  failureCode,
  requestedBy: requestedBy.email,
  createdAt,
});

const toRecord = ({ payin, payer, refunds }: AdminPayin): PaymentRecord => ({
  ...withPayer({ payin, payer }),
  refunds: refunds.map(toRefund),
});

const toTotal = ({ count, value }: ApiTotal): Total => ({ count, cents: value });

const toDashboard = (answer: ApiDashboard): Dashboard => ({
  from: answer.from,
  to: answer.to,
  totals: answer.totals.map(({ currency, created, succeeded, failed, refunded }) => ({
    currency,
    withoutResult: toTotal(created),
    succeeded: toTotal(succeeded),
    failed: toTotal(failed),
    refunded: toTotal(refunded),
  })),
  failureRate: answer.failureRate,
  payments: answer.payinsWithoutResult,
  refunds: answer.refundsWithoutResult,
  ledger: answer.ledger,
  alerts: answer.alerts,
});
