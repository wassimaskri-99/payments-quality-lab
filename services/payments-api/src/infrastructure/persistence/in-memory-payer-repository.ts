import type { PayerRepository } from '../../application/ports/payer-repository.js';
import type { Payer } from '../../domain/payer/payer.js';
import type { PayerId } from '../../domain/payer/value-objects.js';

export class InMemoryPayerRepository implements PayerRepository {
  private readonly payers = new Map<PayerId, Payer>();

  save(payer: Payer): Promise<void> {
    this.payers.set(payer.id, payer);
    return Promise.resolve();
  }

  findById(id: PayerId): Promise<Payer | undefined> {
    return Promise.resolve(this.payers.get(id));
  }
}
