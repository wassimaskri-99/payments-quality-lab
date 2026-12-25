import {
  acknowledgeRefund,
  canBeAsked,
  type ProviderRefund,
  type Refund,
  refuseRefund,
} from '../../domain/refund/refund.js';
import type { RequestContext } from '../dto/request-context.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import { ProviderFailure } from '../ports/payment-provider.js';
import type { RefundProvider } from '../ports/refund-provider.js';
import type { Clock } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { fromProvider } from './provider-call.js';
import { recordRefund } from './record-refund.js';

export interface SendRefundDeps {
  readonly provider: Pick<RefundProvider, 'refundPayin'>;
  readonly unitOfWork: UnitOfWork;
  readonly payers: Pick<PayerRepository, 'findById'>;
  readonly clock: Clock;
}

/**
 * Steps 2 and 3 of a refund that is stored (docs/adr/0015-refunds.md): ask Mangopay, without any lock, then store what it says.
 * Safe to run again for the same refund: Mangopay gets the same key. After 23 hours it does nothing: that key would be forgotten.
 */
export class SendRefund {
  constructor(private readonly deps: SendRefundDeps) {}

  /** The refund as it is stored after that. Rejects when the result is unknown: the refund then stays CREATED. */
  async execute(refund: Refund, ctx: RequestContext): Promise<Refund> {
    if (!canBeAsked(refund, this.deps.clock.now())) return refund;
    const answer = await this.ask(refund, ctx);
    const now = this.deps.clock.now();
    const changed = answer === 'refused' ? refuseRefund(refund, now) : acknowledgeRefund(refund, answer, now);
    return this.deps.unitOfWork.run(async stores => {
      if (await recordRefund(changed, stores)) return changed;
      return (await stores.refunds.findById(refund.id)) ?? refund; // somebody else ended it first: what is stored wins
    });
  }

  private async ask(refund: Refund, ctx: RequestContext): Promise<ProviderRefund | 'refused'> {
    const { provider } = this.deps;
    const request = { refundId: refund.id, amount: refund.amount, ...(await this.providerIdsOf(refund)) };
    try {
      return await provider.refundPayin(request, ctx);
    } catch (error) {
      if (error instanceof ProviderFailure && error.kind === 'REJECTED') return 'refused';
      return fromProvider(Promise.reject(error));
    }
  }

  private async providerIdsOf({ payinId }: Refund) {
    const { unitOfWork, payers } = this.deps;
    const payin = await unitOfWork.run(({ payins }) => payins.findById(payinId));
    const payer = payin && (await payers.findById(payin.payerId));
    if (!payin || !payer) throw new Error('Pay-in of a refund not found'); // the storage refuses a refund without them
    return { providerPayinId: payin.providerPayinId, providerUserId: payer.providerUserId };
  }
}
