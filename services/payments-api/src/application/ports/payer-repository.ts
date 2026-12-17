import type { Payer } from '../../domain/payer/payer.js';
import type { PayerId } from '../../domain/payer/value-objects.js';

export interface PayerRepository {
  save(payer: Payer): Promise<void>;
  findById(id: PayerId): Promise<Payer | undefined>;
}
