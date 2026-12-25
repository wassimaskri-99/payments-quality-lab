import type { RequestContext } from '../../../application/dto/request-context.js';
import type { PayinPosition, PayinRepository, UnsettledWindow } from '../../../application/ports/payin-repository.js';
import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import type { Payin, PayinStatus } from '../../../domain/payin/payin.js';
import type { PayinId } from '../../../domain/payin/value-objects.js';
import { samePayin } from '../payin-registration.js';
import type { Journal } from './journal.js';

/** Of the history kept by PostgreSQL, only what the use cases read: who created the pay-in. */
export type PayinTable = Map<PayinId, { readonly payin: Payin; readonly createdBy: string }>;

const isAfter = (payin: PayinPosition, { createdAt, id }: PayinPosition): boolean =>
  payin.createdAt > createdAt || (payin.createdAt.getTime() === createdAt.getTime() && payin.id > id);

export class InMemoryPayinRepository implements PayinRepository {
  constructor(
    private readonly payins: PayinTable,
    private readonly payers: Pick<PayerRepository, 'findById'>,
    private readonly journal: Journal,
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

  findUnsettled({ from, to, after, limit }: UnsettledWindow): Promise<readonly Payin[]> {
    const found = this.unsettled().filter(
      p => p.createdAt >= from && p.createdAt <= to && (after === undefined || isAfter(p, after)),
    );
    return Promise.resolve(found.sort((a, b) => (isAfter(a, b) ? 1 : -1)).slice(0, limit));
  }

  countUnsettledBefore(date: Date): Promise<number> {
    return Promise.resolve(this.unsettled().filter(p => p.createdAt < date).length);
  }

  private unsettled(): Payin[] {
    return [...this.payins.values()].map(({ payin }) => payin).filter(payin => payin.status === 'CREATED');
  }

  private byProvider(providerPayinId: string): Payin | undefined {
    return [...this.payins.values()].find(({ payin }) => payin.providerPayinId === providerPayinId)?.payin;
  }
}
