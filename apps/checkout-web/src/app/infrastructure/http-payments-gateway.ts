import type { PaymentsClient } from '@checkout-client/client';
import type { PaymentOrder, PaymentsGateway } from '../application/payments-gateway';
import type { Page } from '../domain/page';

import type { Payer } from '../domain/payer';
import type { Payment, Status } from '../domain/payment';
import { ApiCalls, toPage, toPayer, toPayment } from './api-calls';

/** Adapter: payments-api through checkout-client, whose calls are verified against the API by Pact. */
export class HttpPaymentsGateway implements PaymentsGateway {
  constructor(
    private readonly client: PaymentsClient,
    private readonly calls = new ApiCalls(),
  ) {}

  find(payerId: string): Promise<Payer> {
    return this.calls.run(this.client.getUser(payerId), toPayer);
  }

  startPayment({ payerId, amountInCents, returnUrl }: PaymentOrder, idempotencyKey: string): Promise<Payment> {
    const amount = { value: amountInCents, currency: 'EUR' } as const;
    return this.calls.run(this.client.createPayin({ payerId, amount, returnUrl }, idempotencyKey), toPayment);
  }

  findPayment(paymentId: string): Promise<Payment> {
    return this.calls.run(this.client.getPayin(paymentId), toPayment);
  }

  listPayments(status: Status | undefined, after?: string): Promise<Page<Payment>> {
    const query = { ...(status && { status }), ...(after !== undefined && { cursor: after }) };
    return this.calls.run(this.client.listPayins(query), toPage(toPayment));
  }
}
