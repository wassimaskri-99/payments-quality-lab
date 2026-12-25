import type { RefundRepository, UnsettledRefunds } from '../../../application/ports/refund-repository.js';
import type { PayinId } from '../../../domain/payin/value-objects.js';
import type { Refund, RefundId, RefundStatus } from '../../../domain/refund/refund.js';
import type { Journal } from './journal.js';
import { isAfter } from './newest-first.js';

/** The oldest date of creation at which this refund is still looked at. */
export const oldestLookedAt = (
  { providerRefundId }: Refund,
  { readFrom, askedFrom }: Pick<UnsettledRefunds, 'readFrom' | 'askedFrom'>,
) => (providerRefundId === undefined ? askedFrom : readFrom);

/** Refunds of this process (PERSISTENCE=memory). */
export class InMemoryRefunds {
  private readonly refunds = new Map<RefundId, Refund>();

  /** For the filter of the pay-ins. */
  hasStatus(payinId: PayinId, status: RefundStatus): boolean {
    return this.of(payinId).some(refund => refund.status === status);
  }

  in(journal: Journal): RefundRepository {
    return {
      create: refund => this.create(refund, journal),
      update: refund => this.update(refund, journal),
      findById: id => Promise.resolve(this.refunds.get(id)),
      findByRequestKey: key => Promise.resolve(this.all().find(({ requestKey }) => requestKey === key)),
      findByProviderRefundId: id => Promise.resolve(this.all().find(refund => refund.providerRefundId === id)),
      findByPayin: payinId => Promise.resolve(this.of(payinId)),
      refundedCents: ids => Promise.resolve(this.refundedCents(ids)),
      findUnsettled: window => Promise.resolve(this.unsettled(window)),
      countAbandoned: limits =>
        Promise.resolve(this.running().filter(r => r.createdAt < oldestLookedAt(r, limits)).length),
    };
  }

  private async create(refund: Refund, journal: Journal): Promise<boolean> {
    await journal.lock(`refund-key:${refund.requestKey}`);
    if (this.all().some(({ requestKey }) => requestKey === refund.requestKey)) return false;
    this.refunds.set(refund.id, refund);
    journal.onRollback(() => this.refunds.delete(refund.id));
    return true;
  }

  private async update(refund: Refund, journal: Journal): Promise<boolean> {
    await journal.lock(`refund:${refund.id}`);
    const stored = this.refunds.get(refund.id);
    if (stored?.status !== 'CREATED') return false;
    const { id, providerRefundId } = refund;
    if (stored.providerRefundId !== undefined && stored.providerRefundId !== providerRefundId) return false;
    if (providerRefundId && this.all().some(r => r.id !== id && r.providerRefundId === providerRefundId)) {
      throw new Error('Provider refund already linked to another refund');
    }
    this.refunds.set(refund.id, refund);
    journal.onRollback(() => this.refunds.set(refund.id, stored));
    return true;
  }

  private refundedCents(ids: readonly PayinId[]): ReadonlyMap<PayinId, number> {
    const cents = ids.map(id => {
      const done = this.of(id).filter(({ status }) => status === 'SUCCEEDED');
      return [id, done.reduce((sum, { amount }) => sum + amount.value, 0)] as const;
    });
    return new Map(cents.filter(([, sum]) => sum > 0));
  }

  private unsettled({ after, limit, to, ...limits }: UnsettledRefunds): readonly Refund[] {
    return this.running()
      .filter(r => r.createdAt >= oldestLookedAt(r, limits) && r.createdAt <= to && (!after || isAfter(r, after)))
      .sort((a, b) => (isAfter(a, b) ? 1 : -1))
      .slice(0, limit);
  }

  private running(): Refund[] {
    return this.all().filter(({ status }) => status === 'CREATED');
  }

  private of(payinId: PayinId): readonly Refund[] {
    const found = this.all().filter(refund => refund.payinId === payinId);
    return found.sort((a, b) => (isAfter(a, b) ? 1 : -1));
  }

  all(): Refund[] {
    return [...this.refunds.values()];
  }
}
