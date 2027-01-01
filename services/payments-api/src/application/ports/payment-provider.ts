import type { PayerIdentity } from '../../domain/payer/payer.js';
import type { PayinOutcome } from '../../domain/payin/payin.js';
import type { Money, ReturnUrl } from '../../domain/payin/value-objects.js';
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

export interface CardPayinRequest {
  readonly providerUserId: string;
  readonly amount: Money;
  readonly returnUrl: ReturnUrl;
}

/** Port to the payment provider, for card pay-ins. Throws only ProviderFailure. */
export interface PayinProvider {
  /** Asks for a payment page: `redirectUrl`, where the payer enters the card. Same rule for the key as createPayer. */
  createCardPayin(
    request: CardPayinRequest,
    idempotencyKey: string,
    ctx: RequestContext,
  ): Promise<{ providerPayinId: string; redirectUrl: string }>;
  /** How the provider ended the pay-in; undefined = not ended. The only source of truth for a result. */
  readPayinOutcome(providerPayinId: string, amount: Money, ctx: RequestContext): Promise<PayinOutcome | undefined>;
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
