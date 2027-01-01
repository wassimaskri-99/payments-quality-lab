import type { Dashboard } from '../domain/dashboard';
import type { Payer } from '../domain/payer';
import type { PaymentFilters } from '../domain/payment-filters';
import type { PaymentRecord } from '../domain/refund';
import type { AdminGateway, PaymentWithPayer } from './admin-gateway';
import type { Page } from '../domain/page';
import { type Result, resultOf } from './result';

/** Use case: the payments of everybody that match the filters. */
export class SearchPayments {
  constructor(private readonly gateway: AdminGateway) {}

  execute(filters: PaymentFilters, after?: string): Promise<Result<Page<PaymentWithPayer>>> {
    return resultOf(this.gateway.searchPayments(filters, after));
  }
}

/** Use case: one payment with its payer and its refunds. */
export class ReadPaymentRecord {
  constructor(private readonly gateway: AdminGateway) {}

  execute(paymentId: string): Promise<Result<PaymentRecord>> {
    return resultOf(this.gateway.readPayment(paymentId));
  }
}

/** Use case: all the payers, or the one that has this number. */
export class ListPayers {
  constructor(private readonly gateway: AdminGateway) {}

  execute(payerId: string | undefined, after?: string): Promise<Result<Page<Payer>>> {
    return resultOf(this.gateway.listPayers(payerId, after));
  }
}

const DAY_MS = 24 * 3600 * 1000;

/** Use case: how the last days went, until now. */
export class ReadDashboard {
  constructor(
    private readonly gateway: AdminGateway,
    private readonly now: () => Date,
  ) {}

  execute(days: number): Promise<Result<Dashboard>> {
    const to = this.now();
    return resultOf(this.gateway.readDashboard({ from: new Date(to.getTime() - days * DAY_MS), to }));
  }
}
