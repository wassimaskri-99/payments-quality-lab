import { type Payin, settlePayin } from '../../domain/payin/payin.js';
import { readResultEvent } from '../../domain/payment-event/payment-event.js';
import { notBefore } from '../../domain/shared/not-before.js';
import type { RequestContext } from '../dto/request-context.js';
import type { PayinProvider } from '../ports/payment-provider.js';
import type { Clock } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { fromProvider } from './provider-call.js';

export interface SettlePayinDeps {
  readonly unitOfWork: UnitOfWork;
  readonly provider: Pick<PayinProvider, 'readPayinOutcome'>;
  readonly clock: Clock;
}

/**
 * Use case: read the result of a pay-in at Mangopay without waiting for its notification (docs/adr/0013). Status, history
 * and event are stored together, by one caller only: the others, notification included, find the status already changed.
 */
export class SettlePayin {
  constructor(private readonly deps: SettlePayinDeps) {}

  /** true = settled by this call; false = still running at Mangopay, or settled by somebody else meanwhile. */
  async execute(payin: Payin, ctx: RequestContext): Promise<boolean> {
    const { provider, clock, unitOfWork } = this.deps;
    const outcome = await fromProvider(provider.readPayinOutcome(payin.providerPayinId, payin.amount, ctx));
    if (!outcome) return false;
    const ended = settlePayin(payin, outcome, notBefore(payin.createdAt, clock.now()));
    return unitOfWork.run(async ({ payins, outbox }) => {
      if (!(await payins.changeStatus(ended, 'CREATED', ctx))) return false;
      const requestId = (await payins.creationRequestId(ended.id)) ?? ctx.requestId;
      await outbox.add(readResultEvent(ended), { requestId });
      return true;
    });
  }
}
