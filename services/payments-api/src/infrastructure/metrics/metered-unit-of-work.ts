import { KPI_CATALOGUE, type Metrics } from '../../application/ports/metrics.js';
import type { TransactionalStores, UnitOfWork } from '../../application/ports/unit-of-work.js';
import type { Payin } from '../../domain/payin/payin.js';

type Count = (metrics: Metrics) => void;

const EVENT_TYPES = KPI_CATALOGUE.webhooks_deduplicated_total.labels.event_type;
/** The type comes from a caller that nobody knows: only those of the catalogue become a label. */
const eventTypeLabel = (type: string) => EVENT_TYPES.find(known => known === type) ?? 'OTHER';

/**
 * Counts what was really stored, whoever stored it: request, notification or reconciliation. One place instead of one in
 * each use case, and nothing is counted when the unit of work is undone.
 */
export class MeteredUnitOfWork implements UnitOfWork {
  constructor(
    private readonly inner: UnitOfWork,
    private readonly metrics: Metrics,
  ) {}

  async run<T>(work: (stores: TransactionalStores) => Promise<T>): Promise<T> {
    const counts: Count[] = [];
    const result = await this.inner.run(stores => work(counting(stores, count => void counts.push(count))));
    for (const count of counts) count(this.metrics);
    return result;
  }
}

function counting(stores: TransactionalStores, later: (count: Count) => void): TransactionalStores {
  return {
    ...stores,
    payins: countingPayins(stores.payins, later),
    refunds: countingRefunds(stores.refunds, later),
    receipts: countingReceipts(stores.receipts, later),
  };
}

/** The same store with some methods replaced: everything else is inherited from it. */
const withMethods = <S extends object>(store: S, methods: Partial<S>): S =>
  Object.assign(Object.create(store) as S, methods);

function countingPayins(payins: TransactionalStores['payins'], later: (count: Count) => void) {
  return withMethods(payins, {
    create: async (payin, ctx) => {
      const stored = await payins.create(payin, ctx);
      // another id: stored before, by a first request that was cut
      if (stored.id === payin.id) later(metrics => metrics.increment('payins_total', { status: 'CREATED' }));
      return stored;
    },
    changeStatus: async (payin, from, ctx) => {
      const changed = await payins.changeStatus(payin, from, ctx);
      if (changed) later(metrics => countEnded(payin, metrics));
      return changed;
    },
  });
}

function countEnded({ status, createdAt, updatedAt }: Payin, metrics: Metrics): void {
  if (status === 'CREATED') return;
  metrics.increment('payins_total', { status });
  metrics.observe('payin_settlement_seconds', (updatedAt.getTime() - createdAt.getTime()) / 1000, { status });
}

function countingRefunds(refunds: TransactionalStores['refunds'], later: (count: Count) => void) {
  return withMethods(refunds, {
    create: async refund => {
      const created = await refunds.create(refund);
      if (created) later(metrics => metrics.increment('refunds_total', { status: 'CREATED' }));
      return created;
    },
    update: async refund => {
      const updated = await refunds.update(refund);
      const { status } = refund;
      // still CREATED: only its id at Mangopay was stored
      if (updated && status !== 'CREATED') later(metrics => metrics.increment('refunds_total', { status }));
      return updated;
    },
  });
}

function countingReceipts(receipts: TransactionalStores['receipts'], later: (count: Count) => void) {
  return withMethods(receipts, {
    firstReceipt: async event => {
      const isFirst = await receipts.firstReceipt(event);
      const labels = { event_type: eventTypeLabel(event.type) };
      if (!isFirst) later(metrics => metrics.increment('webhooks_deduplicated_total', labels));
      return isFirst;
    },
  });
}
