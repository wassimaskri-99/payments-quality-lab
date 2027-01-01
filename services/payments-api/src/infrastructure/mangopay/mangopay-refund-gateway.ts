import type { RequestContext } from '../../application/dto/request-context.js';
import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type { PayinRefundRequest, RefundProvider, RefundQuery } from '../../application/ports/refund-provider.js';
import type { ProviderRefund, RefundAtProvider, RefundResult } from '../../domain/refund/refund.js';
import { providerIdempotencyKey } from './idempotency-key.js';
import type { MangopayClient } from './mangopay-client.js';
import {
  fromCreatedRefundDto,
  keyedContent,
  toCreateRefundDto,
  toRefundAtProvider,
  toRefundResult,
} from './mangopay-refund.mapper.js';

/**
 * Refusals given before Mangopay looks at the Idempotency-Key: they say nothing of an earlier try with the same key, which may
 * have moved the money. A token request refused never comes here as REJECTED (mangopay-client.ts).
 */
const BEFORE_THE_KEY = [401, 403, 408];

/** Read as a step in the path, even when encoded: this id comes from a caller that nobody knows, and would choose the URL. */
const DOTS = /^\.{1,2}$/;

/** Adapter: RefundProvider port -> refunds of Mangopay (docs/adr/0015-refunds.md). */
export class MangopayRefundGateway implements RefundProvider {
  constructor(private readonly client: MangopayClient) {}

  async refundPayin(request: PayinRefundRequest, ctx: RequestContext): Promise<ProviderRefund> {
    const path = `/payins/${encodeURIComponent(request.providerPayinId)}/refunds`;
    const body = toCreateRefundDto(request);
    const idempotencyKey = providerIdempotencyKey(path, request.refundId, keyedContent(body));
    const answer = this.client.send({ operation: 'create_refund', method: 'POST', path, body, idempotencyKey, ctx });
    return fromCreatedRefundDto(await answer.catch(asUnknownUnlessRefused));
  }

  async readRefund(query: RefundQuery, ctx: RequestContext): Promise<RefundResult | undefined> {
    return toRefundResult(await this.view(query.providerRefundId, ctx), query);
  }

  async findRefund(providerRefundId: string, ctx: RequestContext): Promise<RefundAtProvider> {
    if (DOTS.test(providerRefundId)) throw new ProviderFailure('REJECTED', 'Not the id of a refund', 0);
    return toRefundAtProvider(await this.view(providerRefundId, ctx), providerRefundId);
  }

  private view(providerRefundId: string, ctx: RequestContext) {
    const path = `/refunds/${encodeURIComponent(providerRefundId)}`;
    return this.client.send({ operation: 'get_refund', method: 'GET', path, ctx });
  }
}

function asUnknownUnlessRefused(error: unknown): never {
  if (error instanceof ProviderFailure && error.kind === 'REJECTED' && BEFORE_THE_KEY.includes(error.status ?? 0)) {
    throw new ProviderFailure('UNAVAILABLE', error.message, error.attempts, error.status);
  }
  throw error;
}
