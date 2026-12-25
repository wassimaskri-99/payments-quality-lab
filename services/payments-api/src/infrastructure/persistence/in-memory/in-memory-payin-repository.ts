import type { RequestContext } from '../../../application/dto/request-context.js';
import type { PageRequest } from '../../../application/ports/page-request.js';
import type { PayinFilter, PayinRepository, UnsettledWindow } from '../../../application/ports/payin-repository.js';
import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import type { Payin, PayinStatus } from '../../../domain/payin/payin.js';
import type { PayinId } from '../../../domain/payin/value-objects.js';
import { samePayin } from '../payin-registration.js';
import type { InMemoryRefunds } from './in-memory-refunds.js';
import type { Journal } from './journal.js';
import { isAfter, newestFirst } from './newest-first.js';

/** Of the history kept by PostgreSQL, only what the use cases read: who created the pay-in. */
export type PayinTable = Map<PayinId, { readonly payin: Payin; readonly createdBy: string }>;

const matches = (payin: Payin, filter: PayinFilter): boolean =>
  [
    filter.id === undefined || [payin.id, payin.providerPayinId].includes(filter.id),
    filter.payerId === undefined || payin.payerId === filter.payerId,
    filter.status === undefined || payin.status === filter.status,
    filter.currency === undefined || payin.amount.currency === filter.currency,
    filter.minAmount === undefined || payin.amount.value >= filter.minAmount,
    filter.maxAmount === undefined || payin.amount.value <= filter.maxAmount,
    filter.createdFrom === undefined || payin.createdAt >= filter.createdFrom,
    filter.createdTo === undefined || payin.createdAt < filter.createdTo,
  ].every(Boolean);

export class InMemoryPayinRepository implements PayinRepository {
  constructor(
    private readonly payins: PayinTable,
    private readonly payers: Pick<PayerRepository, 'findById'>,
    private readonly journal: Journal,
    private readonly refunds: Pick<InMemoryRefunds, 'hasStatus'>,
  ) {}

  async create(payin: Payin, ctx: RequestContext): Promise<Payin> {
    if (!(await this.payers.findById(payin.payerId))) throw new Error('Payer of the pay-in not found');
    await this.journal.lock(`provider-payin:${payin.providerPayinId}`);
    const existing = this.byProvider(payin.providerPayinId);
    if (existing) return samePayin(existing, payin);
    if (this.payins.has(payin.id)) throw new Error('Pay-in id already used');
    this.payins.set(payin.id, { payin, createdBy: ctx.requestId });
    this.journal.onRollback(() => this.payins.delete(payin.id));
    return payin;
  }

  findById(id: PayinId): Promise<Payin | undefined> {
    return Promise.resolve(this.payins.get(id)?.payin);
  }

  async lock(id: PayinId): Promise<Payin | undefined> {
    await this.journal.lock(`payin:${id}`);
    return this.findById(id);
  }

  creationRequestId(id: PayinId): Promise<string | undefined> {
    return Promise.resolve(this.payins.get(id)?.createdBy);
  }

  findByProviderPayinId(providerPayinId: string): Promise<Payin | undefined> {
    return Promise.resolve(this.byProvider(providerPayinId));
  }

  async changeStatus(payin: Payin, from: PayinStatus): Promise<boolean> {
    await this.journal.lock(`payin:${payin.id}`);
    const stored = this.payins.get(payin.id);
    if (stored?.payin.status !== from) return false;
    this.payins.set(payin.id, { ...stored, payin });
    this.journal.onRollback(() => this.payins.set(payin.id, stored));
    return true;
  }

  findPage(filter: PayinFilter, page: PageRequest): Promise<readonly Payin[]> {
    return Promise.resolve(
      newestFirst(
        this.all().filter(payin => matches(payin, filter) && this.hasRefund(payin, filter)),
        page,
      ),
    );
  }

  findUnsettled({ from, to, after, limit }: UnsettledWindow): Promise<readonly Payin[]> {
    const found = this.unsettled().filter(
      p => p.createdAt >= from && p.createdAt <= to && (after === undefined || isAfter(p, after)),
    );
    return Promise.resolve(found.sort((a, b) => (isAfter(a, b) ? 1 : -1)).slice(0, limit));
  }

  countUnsettledBefore(date: Date): Promise<number> {
    return Promise.resolve(this.unsettled().filter(p => p.createdAt < date).length);
  }

  private hasRefund({ id }: Payin, { refundStatus }: PayinFilter): boolean {
    return refundStatus === undefined || this.refunds.hasStatus(id, refundStatus);
  }

  private unsettled(): Payin[] {
    return this.all().filter(payin => payin.status === 'CREATED');
  }

  private all(): Payin[] {
    return [...this.payins.values()].map(({ payin }) => payin);
  }

  private byProvider(providerPayinId: string): Payin | undefined {
    return [...this.payins.values()].find(({ payin }) => payin.providerPayinId === providerPayinId)?.payin;
  }
}
