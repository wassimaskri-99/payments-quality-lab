import type { PayerRepository } from '../../application/ports/payer-repository.js';
import type { Payer } from '../../domain/payer/payer.js';
import type { PayerId } from '../../domain/payer/value-objects.js';
import type { Journal } from './in-memory/journal.js';
import { sameRegistration } from './payer-registration.js';

export class InMemoryPayerRepository implements PayerRepository {
  private readonly payers = new Map<PayerId, Payer>();

  private readonly byProviderUser = new Map<string, Payer>();

  async save(payer: Payer): Promise<Payer> {
    const existing = this.byProviderUser.get(payer.providerUserId);
    if (existing) return sameRegistration(existing, payer);
    if (this.payers.has(payer.id)) throw new Error('Payer id already used');
    this.payers.set(payer.id, payer);
    this.byProviderUser.set(payer.providerUserId, payer);
    return payer;
  }

  /** The same payers, inside a unit of work: a payer saved here is removed when the unit fails. */
  in(journal: Journal): Pick<PayerRepository, 'save'> {
    return {
      save: async payer => {
        await journal.lock(`provider-user:${payer.providerUserId}`);
        const stored = await this.save(payer);
        if (stored === payer) journal.onRollback(() => this.remove(payer));
        return stored;
      },
    };
  }

  findById(id: PayerId): Promise<Payer | undefined> {
    return Promise.resolve(this.payers.get(id));
  }

  private remove({ id, providerUserId }: Payer): void {
    this.payers.delete(id);
    this.byProviderUser.delete(providerUserId);
  }
}
