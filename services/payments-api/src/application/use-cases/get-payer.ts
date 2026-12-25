import { PayerId } from '../../domain/payer/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { Actor } from '../dto/actor.js';
import type { PayerView } from '../dto/payer.dto.js';
import { toPayerView } from '../dto/payer.mapper.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import { canSee } from './ownership.js';

/**
 * Use case: read one payer, its own for a user, anyone for an admin. An id that is malformed, or of somebody else, is simply
 * "not found" (no information leak), and never repeated.
 */
export class GetPayer {
  constructor(private readonly payers: PayerRepository) {}

  async execute(rawId: string, actor: Actor): Promise<PayerView> {
    const id = this.parse(rawId);
    const payer = canSee(actor, id) && (await this.payers.findById(id));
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
