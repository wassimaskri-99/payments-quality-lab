import type { RequestContext } from '../../application/dto/request-context.js';
import {
  type CardPayinRequest,
  type PayinProvider,
  ProviderFailure,
} from '../../application/ports/payment-provider.js';
import type { PayinOutcome } from '../../domain/payin/payin.js';
import type { Money } from '../../domain/payin/value-objects.js';
import { providerIdempotencyKey } from './idempotency-key.js';
import type { MangopayClient } from './mangopay-client.js';
import { fromCreatedPayInDto, toCreateCardWebPayInDto, toPayinOutcome } from './mangopay-payin.mapper.js';

const CREATE_CARD_WEB_PAYIN = '/payins/card/web';

/** Adapter: PayinProvider port -> Card Web PayIn of Mangopay. No card data ever comes here (docs/adr/0006). */
export class MangopayPayinGateway implements PayinProvider {
  constructor(
    private readonly client: MangopayClient,
    /** The platform wallet every pay-in credits. */
    private readonly walletId: string | undefined,
  ) {}

  async createCardPayin(request: CardPayinRequest, idempotencyKey: string, ctx: RequestContext) {
    if (this.walletId === undefined) {
      throw new ProviderFailure('UNAVAILABLE', 'MANGOPAY_PLATFORM_WALLET_ID is not set: no pay-in possible', 0);
    }
    const body = toCreateCardWebPayInDto(request, this.walletId);
    const answer = await this.client.send({
      operation: 'create_payin',
      method: 'POST',
      path: CREATE_CARD_WEB_PAYIN,
      body,
      idempotencyKey: providerIdempotencyKey(CREATE_CARD_WEB_PAYIN, idempotencyKey, body),
      ctx,
    });
    return fromCreatedPayInDto(answer);
  }

  async readPayinOutcome(id: string, amount: Money, ctx: RequestContext): Promise<PayinOutcome | undefined> {
    const answer = await this.client.send({
      operation: 'get_payin',
      method: 'GET',
      path: `/payins/${encodeURIComponent(id)}`,
      ctx,
    });
    return toPayinOutcome(answer, id, amount);
  }
}
