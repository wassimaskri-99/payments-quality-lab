import { type AmountProblem, checkAmount } from '../domain/amount';
import { isSettled, type Payment } from '../domain/payment';
import type { PaymentAttempt, PaymentAttempts } from './payment-attempts';
import { PaymentsFailure, type PaymentsGateway } from './payments-gateway';

export type PaymentStart =
  | { readonly kind: 'started'; readonly redirectUrl: string }
  /** This very payment is already made: show it, do not ask for the money again. */
  | { readonly kind: 'alreadyPaid'; readonly paymentId: string }
  | { readonly kind: 'invalid'; readonly problem: AmountProblem }
  | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/**
 * Use case: start one card payment, whatever the clicks, the retries and the "back" button of the browser.
 * Until its result is known, the same payer and amount are the same payment (same key); another amount is another one.
 */
export class StartPayment {
  constructor(
    private readonly gateway: PaymentsGateway,
    private readonly attempts: PaymentAttempts,
    private readonly newKey: () => string,
    private readonly returnUrl: string,
  ) {}

  /** The payment the person comes back from, if this browser tab started one. */
  paymentInProgress(): string | undefined {
    return this.attempts.read()?.paymentId;
  }

  async execute(payerId: string, rawAmount: string): Promise<PaymentStart> {
    const checked = checkAmount(rawAmount);
    if (!checked.ok) return { kind: 'invalid', problem: checked.problem };
    try {
      return await this.start(payerId, checked.cents);
    } catch (error) {
      if (!(error instanceof PaymentsFailure)) throw error;
      if (this.isOver(error)) this.attempts.clear();
      return { kind: 'failed', failure: error };
    }
  }

  /**
   * This key will give no payment: the API has answered an error, and Mangopay repeats its first answer to a key for
   * 24 hours. A new key charges nobody twice, no payment page was given. `unreachable` and `busy` keep the key: the
   * payment may exist.
   */
  private isOver({ kind }: PaymentsFailure): boolean {
    const answered = kind !== 'unreachable' && kind !== 'busy';
    return answered && this.paymentInProgress() === undefined;
  }

  private async start(payerId: string, amountInCents: number): Promise<PaymentStart> {
    const earlier = this.earlierAttempt(payerId, amountInCents);
    const known = earlier?.paymentId === undefined ? undefined : await this.gateway.findPayment(earlier.paymentId);
    if (known?.status === 'SUCCEEDED') return { kind: 'alreadyPaid', paymentId: known.id };
    if (known && !isSettled(known)) return started(known);

    // no attempt yet, one that failed, or one without an answer: only the last one keeps its key
    const attempt = earlier && !known ? earlier : { payerId, amountInCents, key: this.newKey() };
    this.attempts.save(attempt);
    const payment = await this.gateway.startPayment({ payerId, amountInCents, returnUrl: this.returnUrl }, attempt.key);
    this.attempts.save({ ...attempt, paymentId: payment.id });
    return started(payment);
  }

  private earlierAttempt(payerId: string, amountInCents: number): PaymentAttempt | undefined {
    const last = this.attempts.read();
    return last?.payerId === payerId && last.amountInCents === amountInCents ? last : undefined;
  }
}

const started = ({ redirectUrl }: Payment): PaymentStart => ({ kind: 'started', redirectUrl });
