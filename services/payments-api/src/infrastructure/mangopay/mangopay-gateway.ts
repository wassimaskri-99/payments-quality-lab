import type { RequestContext } from '../../application/dto/request-context.js';
import type { PaymentProvider } from '../../application/ports/payment-provider.js';
import type { PayerIdentity } from '../../domain/payer/payer.js';
import type { MangopayClient } from './mangopay-client.js';
import { providerIdempotencyKey } from './idempotency-key.js';
import { fromNaturalUserDto, toCreateNaturalUserDto } from './mangopay.mapper.js';

/** Also for a PAYER, who has no SCA step: /users/natural was stopped by Mangopay on 2025-12-15. */
const CREATE_NATURAL_USER = '/sca/users/natural';

/** Adapter: PaymentProvider port -> Mangopay REST API v2.01 (payers). */
export class MangopayGateway implements PaymentProvider {
  constructor(private readonly client: MangopayClient) {}

  async createPayer(
    identity: PayerIdentity,
    idempotencyKey: string,
    ctx: RequestContext,
  ): Promise<{ providerUserId: string }> {
    const body = toCreateNaturalUserDto(identity);
    const answer = await this.client.send({
      operation: 'create_payer',
      method: 'POST',
      path: CREATE_NATURAL_USER,
      body,
      idempotencyKey: providerIdempotencyKey(CREATE_NATURAL_USER, idempotencyKey, body),
      ctx,
    });
    return fromNaturalUserDto(answer);
  }
}
