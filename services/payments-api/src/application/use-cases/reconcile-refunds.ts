import { ASKED_AGAIN_FOR_MS, type Refund } from '../../domain/refund/refund.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { Reconciliation, type ReconciliationDeps } from './reconciliation.js';
import type { SettleRefund } from './settle-refund.js';

export interface ReconcileRefundsDeps extends ReconciliationDeps {
  readonly unitOfWork: UnitOfWork;
  readonly settleRefund: Pick<SettleRefund, 'execute'>;
}

const MINUTE_MS = 60_000;
/** The request of the admin lasts 77 s at most: after 5 minutes, it is over, or its process is dead. */
const REQUEST_OVER_MS = 5 * MINUTE_MS;
const GIVE_UP_AFTER_MS = 7 * 24 * 60 * MINUTE_MS;

/**
 * The dates of creation of the refunds without a result that are looked at again. Before `readFrom`, those Mangopay knows are
 * given up; before `askedFrom`, those without an id of Mangopay: it has forgotten the key, asking could give back twice.
 */
export const lateRefunds = (now: Date) => ({
  readFrom: new Date(now.getTime() - GIVE_UP_AFTER_MS),
  askedFrom: new Date(now.getTime() - ASKED_AGAIN_FOR_MS),
  to: new Date(now.getTime() - REQUEST_OVER_MS),
});

/** Use case: find again at Mangopay the result of the refunds that nobody told us (docs/adr/0015-refunds.md). */
export class ReconcileRefunds extends Reconciliation<Refund> {
  constructor({ unitOfWork, settleRefund, ...deps }: ReconcileRefundsDeps) {
    super(
      {
        find: (now, page) => unitOfWork.run(({ refunds }) => refunds.findUnsettled({ ...lateRefunds(now), ...page })),
        countAbandoned: now => unitOfWork.run(({ refunds }) => refunds.countAbandoned(lateRefunds(now))),
        settle: (refund, ctx) => settleRefund.execute(refund, ctx),
        readFrom: now => lateRefunds(now).readFrom,
      },
      deps,
    );
  }
}
