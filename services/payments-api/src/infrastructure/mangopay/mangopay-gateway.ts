import type { RequestContext } from '../../application/dto/request-context.js';
import type { PaymentProvider } from '../../application/ports/payment-provider.js';
import type { PayerIdentity } from '../../domain/payer/payer.js';
import type { MangopayClient } from './mangopay-client.js';
import { fromNaturalUserDto, toCreateNaturalUserDto } from './mangopay.mapper.js';

/** Adapter: PaymentProvider port -> Mangopay REST API v2.01 (payers). */
export class MangopayGateway implements PaymentProvider {
  constructor(private readonly client: MangopayClient) {}

  async createPayer(
    identity: PayerIdentity,
    idempotencyKey: string,
    ctx: RequestContext,
  ): Promise<{ providerUserId: string }> {
    const body = await this.client.send({
      method: 'POST',
      path: '/users/natural',
      body: toCreateNaturalUserDto(identity),
      idempotencyKey,
      ctx,
    });
    return fromNaturalUserDto(body);
  }
}
