import type { Payer } from '../domain/payer';
import type { PayerDraft } from '../domain/payer-draft';
import type { Payment } from '../domain/payment';

/**
 * Why a call did not give a result, in terms of what the person can do:
 * - refused: this request will never pass as it is
 * - busy: the same request is still running, wait `retryAfterSeconds`
 * - unavailable: the service or Mangopay is down, the same request can be sent again
 * - unreachable: no answer at all, nobody knows whether it was processed
 * - keyReused: the key was used for something else, the next try needs a new one
 */
export type FailureKind = 'refused' | 'busy' | 'unavailable' | 'unreachable' | 'notFound' | 'keyReused';

export interface FailureDetails {
  /** What the person can give to the support (X-Request-Id). */
  readonly reference?: string | undefined;
  readonly retryAfterSeconds?: number | undefined;
}

/** The only error a PaymentsGateway may throw. */
export class PaymentsFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly details: FailureDetails = {},
  ) {
    super(kind);
    this.name = 'PaymentsFailure';
  }
}

/** A card payment to start. Its key follows the same rule as for a payer. */
export interface PaymentOrder {
  readonly payerId: string;
  readonly amountInCents: number;
  /** Where Mangopay sends the person back. */
  readonly returnUrl: string;
}

/** Port to payments-api. */
export interface PaymentsGateway {
  /** Creates the payer once for one key: the same key must be sent when the same request is tried again. */
  register(draft: PayerDraft, idempotencyKey: string): Promise<Payer>;
  find(payerId: string): Promise<Payer>;
  startPayment(order: PaymentOrder, idempotencyKey: string): Promise<Payment>;
  findPayment(paymentId: string): Promise<Payment>;
}
