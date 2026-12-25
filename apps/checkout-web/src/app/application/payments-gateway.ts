import type { Payer } from '../domain/payer';
import type { Payment, Status } from '../domain/payment';
import type { Page } from '../domain/page';

/**
 * Why a call did not give a result, in terms of what the person can do:
 * - refused: this request will never pass as it is
 * - busy: the same request is still running, wait `retryAfterSeconds`
 * - unavailable: the service or Mangopay is down, the same request can be sent again
 * - unreachable: no answer at all, nobody knows whether it was processed
 * - keyReused: the key was used for something else, the next try needs a new one
 * - signedOut: the session is over, sign in again; nothing was done
 * - forbidden: not for this account
 * - wrongCredentials: unknown e-mail or wrong password, nobody says which
 * - emailTaken: an account already has this e-mail
 * - tooManyAttempts: wait `retryAfterSeconds`
 * - notRefundable, aboveLeft: this payment did not succeed, or less is left than what is asked
 */
export type FailureKind =
  | 'refused'
  | 'busy'
  | 'unavailable'
  | 'unreachable'
  | 'notFound'
  | 'keyReused'
  | 'signedOut'
  | 'forbidden'
  | 'wrongCredentials'
  | 'emailTaken'
  | 'tooManyAttempts'
  | 'notRefundable'
  | 'aboveLeft';

export interface FailureDetails {
  /** What the person can give to the support (X-Request-Id). */
  readonly reference?: string | undefined;
  readonly retryAfterSeconds?: number | undefined;
}

/** The only error a gateway may throw. */
export class PaymentsFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly details: FailureDetails = {},
  ) {
    super(kind);
    this.name = 'PaymentsFailure';
  }
}

/** A card payment to start. The same key must be sent when the same request is tried again. */
export interface PaymentOrder {
  readonly payerId: string;
  readonly amountInCents: number;
  /** Where Mangopay sends the person back. */
  readonly returnUrl: string;
}

/** Port to payments-api: what a user does. */
export interface PaymentsGateway {
  find(payerId: string): Promise<Payer>;
  startPayment(order: PaymentOrder, idempotencyKey: string): Promise<Payment>;
  findPayment(paymentId: string): Promise<Payment>;
  /** The payments of the person who is signed in; `status` undefined = all of them. */
  listPayments(status: Status | undefined, after?: string): Promise<Page<Payment>>;
}
