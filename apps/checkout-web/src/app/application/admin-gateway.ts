import type { Dashboard } from '../domain/dashboard';
import type { Payer } from '../domain/payer';
import type { Currency, Payment } from '../domain/payment';
import type { PaymentFilters } from '../domain/payment-filters';
import type { PaymentRecord, Refund } from '../domain/refund';
import type { Page } from '../domain/page';

export interface PaymentWithPayer {
  readonly payment: Payment;
  readonly payer: Payer;
}

export interface RefundOrder {
  readonly paymentId: string;
  readonly amountInCents: number;
  readonly currency: Currency;
}

/** `to` is excluded. */
export interface Period {
  readonly from: Date;
  readonly to: Date;
}

/** Port to payments-api: what an admin does. Throws PaymentsFailure only. */
export interface AdminGateway {
  /** `size`: how many for one page, when it matters. */
  searchPayments(filters: PaymentFilters, after?: string, size?: number): Promise<Page<PaymentWithPayer>>;
  readPayment(paymentId: string): Promise<PaymentRecord>;
  /** One refund for one key, whatever the number of calls: the same key must be sent until an answer is received. */
  refund(order: RefundOrder, idempotencyKey: string): Promise<Refund>;
  listPayers(payerId: string | undefined, after?: string): Promise<Page<Payer>>;
  readDashboard(period: Period): Promise<Dashboard>;
}
