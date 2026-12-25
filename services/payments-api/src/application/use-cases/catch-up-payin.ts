import type { Payin } from '../../domain/payin/payin.js';
import type { RequestContext } from '../dto/request-context.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import type { SettlePayin } from './settle-payin.js';

export interface CatchUpPayinDeps {
  readonly unitOfWork: UnitOfWork;
  readonly settlePayin: Pick<SettlePayin, 'execute'>;
  readonly onFailure: (payin: Payin, error: unknown) => void;
}

/**
 * Use case: a pay-in has just been stored; when its result was notified before that (the answer of Mangopay to its creation
 * was lost or late), the notification was accepted as one of an unknown pay-in and never comes again: read the result now.
 */
export class CatchUpPayin {
  constructor(private readonly deps: CatchUpPayinDeps) {}

  /** Never fails: the pay-in exists, and the reconciliation reads it again later. */
  async execute(payin: Payin, ctx: RequestContext): Promise<void> {
    if (payin.status !== 'CREATED') return; // stored by a first request that was killed, and ended since: nothing to read
    const { unitOfWork, settlePayin, onFailure } = this.deps;
    try {
      const notified = await unitOfWork.run(({ receipts }) => receipts.hasResultOf(payin.providerPayinId));
      if (notified) await settlePayin.execute(payin, ctx);
    } catch (error) {
      onFailure(payin, error);
    }
  }
}
