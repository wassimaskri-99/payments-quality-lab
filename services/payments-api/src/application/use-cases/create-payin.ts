import { type Payin, startPayin } from '../../domain/payin/payin.js';
import { Money, type ReturnOrigin, ReturnUrl } from '../../domain/payin/value-objects.js';
import { PayerId } from '../../domain/payer/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { CreatePayinCommand, CreatePayinResult } from '../dto/payin.dto.js';
import { toPayinView } from '../dto/payin.mapper.js';
import type { RequestContext } from '../dto/request-context.js';
import type { IdempotencyStore } from '../ports/idempotency-store.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import type { PayinProvider } from '../ports/payment-provider.js';
import type { Clock, IdGenerator } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import type { CatchUpPayin } from './catch-up-payin.js';
import { oncePerKey, requireKey } from './once-per-key.js';
import { fromProvider } from './provider-call.js';

export interface CreatePayinDeps {
  readonly provider: PayinProvider;
  readonly payers: Pick<PayerRepository, 'findById'>;
  readonly unitOfWork: UnitOfWork;
  readonly idempotency: IdempotencyStore<Payin>;
  readonly clock: Clock;
  readonly ids: Pick<IdGenerator, 'newPayinId'>;
  readonly catchUpPayin: Pick<CatchUpPayin, 'execute'>;
  /** Sites a payer may be sent back to; undefined = all of them. */
  readonly returnOrigins: readonly ReturnOrigin[] | undefined;
}

interface PayinRequest {
  readonly payerId: PayerId;
  readonly amount: Money;
  readonly returnUrl: ReturnUrl;
}

/** Use case: start a card payment of a payer at Mangopay, exactly once per idempotency key. */
export class CreatePayin {
  constructor(private readonly deps: CreatePayinDeps) {}

  async execute(cmd: CreatePayinCommand, ctx: RequestContext): Promise<CreatePayinResult> {
    const key = requireKey(cmd.idempotencyKey);
    const request: PayinRequest = {
      payerId: PayerId.parse(cmd.payerId),
      amount: Money.create(cmd.amount.value, cmd.amount.currency),
      returnUrl: ReturnUrl.parse(cmd.returnUrl, this.deps.returnOrigins),
    };
    const content = ['payin', request.payerId, request.amount.value, request.amount.currency, request.returnUrl];
    const { value, replayed } = await oncePerKey(this.deps.idempotency, key, content, () =>
      this.start(request, key, ctx),
    );
    // once the key is released from its lease, and the answer is still the pay-in as created: GET gives the result
    if (!replayed) await this.deps.catchUpPayin.execute(value, ctx);
    return { payin: toPayinView(value), replayed };
  }

  /** Mangopay first, then the store: after a crash in between, the same key gives the same Mangopay pay-in again. */
  private async start(request: PayinRequest, key: string, ctx: RequestContext): Promise<Payin> {
    const { provider, payers, unitOfWork, ids, clock } = this.deps;
    const payer = await payers.findById(request.payerId);
    if (!payer) throw new ApplicationError('PAYER_NOT_FOUND', `No payer ${request.payerId}`);
    const { amount, returnUrl } = request;
    const { providerUserId } = payer;
    const created = await fromProvider(provider.createCardPayin({ providerUserId, amount, returnUrl }, key, ctx));
    const payin = startPayin({ ...request, ...created, id: ids.newPayinId(), createdAt: clock.now() });
    return unitOfWork.run(({ payins }) => payins.create(payin, ctx));
  }
}
