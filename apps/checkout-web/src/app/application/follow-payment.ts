import { isSettled, type Payment } from '../domain/payment';
import { type PaymentAttempts, without } from './payment-attempts';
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

  /** A read that fails is told only when there is nothing to show: a person who has just paid must not lose the page. */
  async *execute(paymentId: string): AsyncGenerator<PaymentView> {
    let payment: Payment | undefined;
    for (let read = 1; read <= READS; read++) {
      const result = await this.look(paymentId);
      if (result instanceof PaymentsFailure) {
        if (!payment) return yield { kind: 'failed', failure: result };
      } else {
        payment = result;
      }
      const waiting = read < READS && !isSettled(payment);
      yield { kind: 'found', payment, waiting };
      if (!waiting) return;
      await this.wait(PAUSE_MS);
    }
  }

  /** The result is about to be shown: the same amount asked from now on is a new payment. */
  private forget(paymentId: string): void {
    const attempts = this.attempts.read();
    const shown = attempts.find(attempt => attempt.paymentId === paymentId);
    if (shown) this.attempts.write(without(attempts, shown));
  }

  private async look(paymentId: string): Promise<Payment | PaymentsFailure> {
    try {
      const payment = await this.gateway.findPayment(paymentId);
      if (isSettled(payment)) this.forget(paymentId);
      return payment;
    } catch (error) {
      if (!(error instanceof PaymentsFailure)) throw error;
      return error;
    }
  }
}
