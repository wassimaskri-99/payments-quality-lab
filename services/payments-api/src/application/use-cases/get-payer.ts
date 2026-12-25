import { PayerId } from '../../domain/payer/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { PayerView } from '../dto/payer.dto.js';
import { toPayerView } from '../dto/payer.mapper.js';
import type { PayerRepository } from '../ports/payer-repository.js';

/** Use case: read one payer. A malformed id is simply "not found" (no information leak), and never repeated. */
export class GetPayer {
  constructor(private readonly payers: PayerRepository) {}

  async execute(rawId: string): Promise<PayerView> {
    const payer = await this.payers.findById(this.parse(rawId));
    if (!payer) throw notFound();
    return toPayerView(payer);
  }

  private parse(rawId: string): PayerId {
    try {
      return PayerId.parse(rawId);
    } catch {
      throw notFound(); // PayerId.parse only fails on a malformed id
    }
  }
}

const notFound = () => new ApplicationError('NOT_FOUND', 'User not found');
