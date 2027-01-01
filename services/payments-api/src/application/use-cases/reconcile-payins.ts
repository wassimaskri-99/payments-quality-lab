import type { Payin } from '../../domain/payin/payin.js';
import type { Metrics } from '../ports/metrics.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { Reconciliation, type ReconciliationDeps } from './reconciliation.js';
import type { SettlePayin } from './settle-payin.js';

export interface ReconcilePayinsDeps extends ReconciliationDeps {
  readonly unitOfWork: UnitOfWork;
  readonly settlePayin: Pick<SettlePayin, 'execute'>;
  readonly metrics: Pick<Metrics, 'increment'>;
}

const MINUTE_MS = 60_000;
/** The payment session of Mangopay lasts 15 minutes; its notification normally comes at once. */
const SETTLED_BY_THEN_MS = 20 * MINUTE_MS;
const GIVE_UP_AFTER_MS = 7 * 24 * 60 * MINUTE_MS;

/** The dates of creation of the pay-ins without a result that are read again: before `from`, they are given up. */
export const latePayins = (now: Date) => ({
  from: new Date(now.getTime() - GIVE_UP_AFTER_MS),
  to: new Date(now.getTime() - SETTLED_BY_THEN_MS),
});

/** Use case: read again at Mangopay the pay-ins whose result was never notified (docs/adr/0013). */
export class ReconcilePayins extends Reconciliation<Payin> {
  constructor({ unitOfWork, settlePayin, metrics, ...deps }: ReconcilePayinsDeps) {
    super(
      {
        find: (now, page) => unitOfWork.run(({ payins }) => payins.findUnsettled({ ...latePayins(now), ...page })),
        countAbandoned: now => unitOfWork.run(({ payins }) => payins.countUnsettledBefore(latePayins(now).from)),
        settle: async (payin, ctx) => {
          const settled = await settlePayin.execute(payin, ctx);
          if (settled) metrics.increment('payins_reconciled_total', {});
          return settled;
        },
        readFrom: now => latePayins(now).from,
      },
      deps,
    );
  }
}
