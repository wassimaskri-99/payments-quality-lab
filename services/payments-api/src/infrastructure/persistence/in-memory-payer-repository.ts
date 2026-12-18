import type { PayerRepository } from '../../application/ports/payer-repository.js';
import type { Payer } from '../../domain/payer/payer.js';
import type { PayerId } from '../../domain/payer/value-objects.js';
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

  findById(id: PayerId): Promise<Payer | undefined> {
    return Promise.resolve(this.payers.get(id));
  }
}
