import { type AmountProblem, checkAmount } from '../domain/amount';
import { isSettled, type Payment } from '../domain/payment';
import {
  attemptFor,
  type PaymentAttempt,
  type PaymentAttempts,
  withAnswer,
  withLatest,
  without,
} from './payment-attempts';
import { PaymentsFailure, type PaymentsGateway } from './payments-gateway';

export type PaymentStart =
  | { readonly kind: 'started'; readonly paymentId: string; readonly redirectUrl: string }
  /** This very payment is already made: show it, do not ask for the money again. */
  | { readonly kind: 'alreadyPaid'; readonly paymentId: string }
  | { readonly kind: 'invalid'; readonly problem: AmountProblem }
  | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/**
 * Use case: start one card payment, whatever the clicks, the retries and the "back" button of the browser.
 * Until its result is known, the same payer and amount are the same payment (same key); another amount is another one.
 * An answer can come after the person has left the form: it only completes its own attempt.
 */
export class StartPayment {
  constructor(
    private readonly gateway: PaymentsGateway,
    private readonly attempts: PaymentAttempts,
    private readonly newKey: () => string,
    private readonly returnUrl: string,
  ) {}

  /** The payment the person comes back from, if this browser tab started one: the latest one that has a page. */
  paymentInProgress(): string | undefined {
    const opened = this.attempts.read().filter(({ paymentId }) => paymentId !== undefined);
    return opened.at(-1)?.paymentId;
  }

  /** Its result has not been shown yet: asking for the same amount again goes on with this payment. */
  isInProgress(paymentId: string): boolean {
    return this.attempts.read().some(attempt => attempt.paymentId === paymentId);
  }

  /** The person leaves for the page of this payment, maybe one begun before others: it is the latest one again. */
  opened(paymentId: string): void {
    const attempts = this.attempts.read();
    const attempt = attempts.find(kept => kept.paymentId === paymentId);
    if (attempt) this.attempts.write(withLatest(attempts, attempt));
  }

  async execute(payerId: string, rawAmount: string): Promise<PaymentStart> {
    const checked = checkAmount(rawAmount);
    if (!checked.ok) return { kind: 'invalid', problem: checked.problem };
    try {
      return await this.start(payerId, checked.cents);
    } catch (error) {
      if (!(error instanceof PaymentsFailure)) throw error;
      return { kind: 'failed', failure: error };
    }
  }

  private async start(payerId: string, amountInCents: number): Promise<PaymentStart> {
    const earlier = attemptFor(this.attempts.read(), { payerId, amountInCents });
    if (earlier?.paymentId !== undefined) {
      const known = await this.find(earlier.paymentId);
      if (known?.status === 'SUCCEEDED') return { kind: 'alreadyPaid', paymentId: known.id };
      if (known && !isSettled(known)) return started(known);
    }
    // no attempt yet, one that failed or is unknown to the API, or one without an answer: only the last keeps its key
    const attempt =
      earlier && earlier.paymentId === undefined ? earlier : { payerId, amountInCents, key: this.newKey() };
    return started(await this.send(attempt));
  }

  /** undefined: the API does not know this payment. Kept, it would block this amount for ever. */
  private async find(paymentId: string): Promise<Payment | undefined> {
    try {
      return await this.gateway.findPayment(paymentId);
    } catch (error) {
      if (error instanceof PaymentsFailure && ['notFound', 'refused'].includes(error.kind)) return undefined;
      throw error;
    }
  }

  private async send(attempt: PaymentAttempt): Promise<Payment> {
    const { payerId, amountInCents, key } = attempt;
    this.attempts.write(withLatest(this.attempts.read(), attempt));
    try {
      const payment = await this.gateway.startPayment({ payerId, amountInCents, returnUrl: this.returnUrl }, key);
      this.attempts.write(withAnswer(this.attempts.read(), { ...attempt, paymentId: payment.id }));
      return payment;
    } catch (error) {
      if (error instanceof PaymentsFailure && isOver(error))
        this.attempts.write(without(this.attempts.read(), attempt));
      throw error;
    }
  }
}

/**
 * This key is of no more use: the API has answered an error, and Mangopay repeats its first answer to a key for
 * 24 hours. After a 504 Mangopay may have created a payment all the same: it stays unused, because its page was given
 * to nobody, so a new key charges nobody twice. `unreachable` and `busy` keep the key: the answer may still be had.
 * So do `signedOut` and `tooManyAttempts`: the API has not looked at the key, which an earlier try may have used.
 */
const isOver = ({ kind }: PaymentsFailure): boolean =>
  !['unreachable', 'busy', 'signedOut', 'tooManyAttempts'].includes(kind);

const started = ({ id, redirectUrl }: Payment): PaymentStart => ({ kind: 'started', paymentId: id, redirectUrl });
