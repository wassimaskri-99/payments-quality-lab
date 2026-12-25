import type { Payer } from '../domain/payer';
import type { Payment } from '../domain/payment';
import type { PaymentsGateway } from './payments-gateway';
import type { Page } from '../domain/page';
import { type Result, resultOf } from './result';

/** Use case: the history of the person, page after page. */
export class ListMyPayments {
  constructor(private readonly gateway: PaymentsGateway) {}

  execute(after?: string): Promise<Result<Page<Payment>>> {
    return resultOf(this.gateway.listPayments(after));
  }
}

export interface Receipt {
  readonly payment: Payment;
  readonly payer: Payer;
}

/** Use case: the receipt of a payment. undefined = this payment has not succeeded, there is none. */
export class ReadReceipt {
  constructor(private readonly gateway: PaymentsGateway) {}

  execute(paymentId: string): Promise<Result<Receipt | undefined>> {
    return resultOf(this.read(paymentId));
  }

  private async read(paymentId: string): Promise<Receipt | undefined> {
    const payment = await this.gateway.findPayment(paymentId);
    if (payment.status !== 'SUCCEEDED') return undefined;
    return { payment, payer: await this.gateway.find(payment.payerId) };
  }
}
