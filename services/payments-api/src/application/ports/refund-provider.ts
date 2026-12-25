import type { Money } from '../../domain/payin/value-objects.js';
import type { ProviderRefund, RefundAtProvider, RefundId, RefundResult } from '../../domain/refund/refund.js';
import type { RequestContext } from '../dto/request-context.js';

export interface PayinRefundRequest {
  /** Ours: the same id gives the same refund at the provider, on every try, for 24 hours only. */
  readonly refundId: RefundId;
  readonly providerPayinId: string;
  readonly providerUserId: string;
  readonly amount: Money;
}

/** A refund, and what it must be: anything else proves nothing. */
export interface RefundQuery {
  readonly providerRefundId: string;
  readonly providerPayinId: string;
  readonly amount: Money;
}

/** Port to the payment provider, for refunds. Throws only ProviderFailure. */
export interface RefundProvider {
  /**
   * Moves money. A failure of kind REJECTED = refused, no money moves, not even from an earlier try. Any other failure
   * tells nothing: the refund may exist.
   */
  refundPayin(request: PayinRefundRequest, ctx: RequestContext): Promise<ProviderRefund>;
  /** How the provider ended this refund; undefined = not ended. The only source of truth for a result. */
  readRefund(query: RefundQuery, ctx: RequestContext): Promise<RefundResult | undefined>;
  /** What the provider shows of a refund that we do not know. REJECTED = it does not know it either. */
  findRefund(providerRefundId: string, ctx: RequestContext): Promise<RefundAtProvider>;
}
