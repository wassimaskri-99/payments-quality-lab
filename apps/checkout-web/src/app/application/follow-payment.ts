import { isSettled, type Payment } from '../domain/payment';
import type { PaymentAttempts } from './payment-attempts';
import { PaymentsFailure, type PaymentsGateway } from './payments-gateway';

export type PaymentView =
  /** `waiting`: still asking for the result. Without it and not settled, the person decides when to ask again. */
  | { readonly kind: 'found'; readonly payment: Payment; readonly waiting: boolean }
  | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/** The result comes a few seconds after the person: Mangopay notifies the API on its own. */
const READS = 10;
const PAUSE_MS = 2000;

/** Use case: show a payment until its result is known. Stops by itself: at the result, or after 20 seconds. */
export class FollowPayment {
  constructor(
    private readonly gateway: PaymentsGateway,
    private readonly attempts: PaymentAttempts,
    private readonly wait: (ms: number) => Promise<void>,
  ) {}

  async *execute(paymentId: string): AsyncGenerator<PaymentView> {
    for (let read = 1; read <= READS; read++) {
      const view = await this.look(paymentId, read < READS);
      yield view;
      if (view.kind === 'failed' || !view.waiting) return;
      await this.wait(PAUSE_MS);
    }
  }

  private async look(paymentId: string, more: boolean): Promise<PaymentView> {
    try {
      const payment = await this.gateway.findPayment(paymentId);
      const settled = isSettled(payment);
      // the same amount asked from now on is a new payment
      if (settled && this.attempts.read()?.paymentId === paymentId) this.attempts.clear();
      return { kind: 'found', payment, waiting: more && !settled };
    } catch (error) {
      if (!(error instanceof PaymentsFailure)) throw error;
      return { kind: 'failed', failure: error };
    }
  }
}
