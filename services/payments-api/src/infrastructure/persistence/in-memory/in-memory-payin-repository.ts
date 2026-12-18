import type { PayinRepository } from '../../../application/ports/payin-repository.js';
import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import type { Payin, PayinStatus } from '../../../domain/payin/payin.js';
import type { PayinId } from '../../../domain/payin/value-objects.js';
import { samePayin } from '../payin-registration.js';
import type { Journal } from './journal.js';

export type PayinTable = Map<PayinId, Payin>;

/** The history is only kept by PostgreSQL: nothing reads it in this process. */
export class InMemoryPayinRepository implements PayinRepository {
  constructor(
    private readonly payins: PayinTable,
    private readonly payers: Pick<PayerRepository, 'findById'>,
    private readonly journal: Journal,
  ) {}

  async create(payin: Payin): Promise<Payin> {
    if (!(await this.payers.findById(payin.payerId))) throw new Error('Payer of the pay-in not found');
    await this.journal.lock(`provider-payin:${payin.providerPayinId}`);
    const existing = this.byProvider(payin.providerPayinId);
    if (existing) return samePayin(existing, payin);
    if (this.payins.has(payin.id)) throw new Error('Pay-in id already used');
    this.payins.set(payin.id, payin);
    this.journal.onRollback(() => this.payins.delete(payin.id));
    return payin;
  }

  findById(id: PayinId): Promise<Payin | undefined> {
    return Promise.resolve(this.payins.get(id));
  }

  findByProviderPayinId(providerPayinId: string): Promise<Payin | undefined> {
    return Promise.resolve(this.byProvider(providerPayinId));
  }

  async changeStatus(payin: Payin, from: PayinStatus): Promise<boolean> {
    await this.journal.lock(`payin:${payin.id}`);
    const stored = this.payins.get(payin.id);
    if (stored?.status !== from) return false;
    this.payins.set(payin.id, payin);
    this.journal.onRollback(() => this.payins.set(payin.id, stored));
    return true;
  }

  private byProvider(providerPayinId: string): Payin | undefined {
    return [...this.payins.values()].find(p => p.providerPayinId === providerPayinId);
  }
}
