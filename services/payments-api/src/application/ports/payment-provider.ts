import type { PayerIdentity } from '../../domain/payer/payer.js';
import type { RequestContext } from '../dto/request-context.js';

/** Port to the payment provider (Mangopay). Implemented in infrastructure/mangopay. */
export interface PaymentProvider {
  /**
   * Creates the payer at the provider. The idempotency key must be the same on every retry.
   * `ctx.requestId` is sent along (X-Request-Id). Throws only ProviderFailure.
   */
  createPayer(
    identity: PayerIdentity,
    idempotencyKey: string,
    ctx: RequestContext,
  ): Promise<{ providerUserId: string }>;
}

export type ProviderFailureKind = 'TIMEOUT' | 'UNAVAILABLE' | 'REJECTED';

/** The only error a PaymentProvider adapter may throw. */
export class ProviderFailure extends Error {
  constructor(
    readonly kind: ProviderFailureKind,
    message: string,
    readonly attempts: number,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderFailure';
  }
}
