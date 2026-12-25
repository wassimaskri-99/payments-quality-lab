import type { RequestContext } from '../../application/dto/request-context.js';
import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type { PayinRefundRequest, RefundProvider, RefundQuery } from '../../application/ports/refund-provider.js';
import type { ProviderRefund, RefundResult } from '../../domain/refund/refund.js';
import { providerIdempotencyKey } from './idempotency-key.js';
import type { MangopayClient } from './mangopay-client.js';
import { fromCreatedRefundDto, keyedContent, toCreateRefundDto, toRefundResult } from './mangopay-refund.mapper.js';

/**
 * Refusals given before Mangopay looks at the Idempotency-Key: they say nothing of an earlier try with the same key, which may
 * have moved the money. A token request refused never comes here as REJECTED (mangopay-client.ts).
 */
const BEFORE_THE_KEY = [401, 403, 408];

/** Adapter: RefundProvider port -> refunds of Mangopay (docs/adr/0015-refunds.md). */
export class MangopayRefundGateway implements RefundProvider {
  constructor(private readonly client: MangopayClient) {}

  async refundPayin(request: PayinRefundRequest, ctx: RequestContext): Promise<ProviderRefund> {
    const path = `/payins/${encodeURIComponent(request.providerPayinId)}/refunds`;
    const body = toCreateRefundDto(request);
    const idempotencyKey = providerIdempotencyKey(path, request.refundId, keyedContent(body));
    const answer = this.client.send({ method: 'POST', path, body, idempotencyKey, ctx });
    return fromCreatedRefundDto(await answer.catch(asUnknownUnlessRefused));
  }

  async readRefund(query: RefundQuery, ctx: RequestContext): Promise<RefundResult | undefined> {
    const path = `/refunds/${encodeURIComponent(query.providerRefundId)}`;
    return toRefundResult(await this.client.send({ method: 'GET', path, ctx }), query);
  }
}

function asUnknownUnlessRefused(error: unknown): never {
  if (error instanceof ProviderFailure && error.kind === 'REJECTED' && BEFORE_THE_KEY.includes(error.status ?? 0)) {
    throw new ProviderFailure('UNAVAILABLE', error.message, error.attempts, error.status);
  }
  throw error;
}
