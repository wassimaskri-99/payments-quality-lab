import { acknowledgeRefund, type Refund } from '../../domain/refund/refund.js';
import type { RequestContext } from '../dto/request-context.js';
import type { RefundProvider } from '../ports/refund-provider.js';
import type { Clock } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { fromProvider } from './provider-call.js';
import { recordRefund } from './record-refund.js';
import type { SendRefund } from './send-refund.js';

export interface SettleRefundDeps {
  readonly unitOfWork: UnitOfWork;
  readonly provider: Pick<RefundProvider, 'readRefund'>;
  readonly sendRefund: Pick<SendRefund, 'execute'>;
  readonly clock: Clock;
}

/**
 * Use case: find the result of a refund that nobody told us (docs/adr/0015-refunds.md). With an id of Mangopay, read it; without
 * one, nobody knows whether Mangopay has it: ask again with the same key, which gives the same refund.
 */
export class SettleRefund {
  constructor(private readonly deps: SettleRefundDeps) {}

  /** true = this refund has got its result; false = still running at Mangopay, or ended by somebody else meanwhile. */
  async execute(refund: Refund, ctx: RequestContext): Promise<boolean> {
    const { unitOfWork, provider, sendRefund, clock } = this.deps;
    const { providerRefundId } = refund;
    if (providerRefundId === undefined) return (await sendRefund.execute(refund, ctx)).status !== 'CREATED';
    const payin = await unitOfWork.run(({ payins }) => payins.findById(refund.payinId));
    if (!payin) throw new Error('Pay-in of a refund not found'); // the storage refuses a refund without its pay-in
    const { providerPayinId } = payin;
    const query = { providerRefundId, providerPayinId, amount: refund.amount };
    const result = await fromProvider(provider.readRefund(query, ctx));
    if (!result) return false;
    const ended = acknowledgeRefund(refund, { providerRefundId, result }, clock.now());
    return unitOfWork.run(stores => recordRefund(ended, stores));
  }
}
