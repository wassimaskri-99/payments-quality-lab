import { PayinId } from '../../domain/payin/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { Actor } from '../dto/actor.js';
import type { PayinView } from '../dto/payin.dto.js';
import { toPayinView } from '../dto/payin.mapper.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { canSee } from './ownership.js';

/**
 * Use case: read a pay-in and its status, its own for a user, any for an admin. An id that is malformed, or of the pay-in of
 * somebody else, is simply "not found" (no information leak), and never repeated.
 */
export class GetPayin {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  async execute(rawId: string, actor: Actor): Promise<PayinView> {
    const id = PayinId.is(rawId) ? rawId : undefined;
    const payin = id && (await this.unitOfWork.run(({ payins }) => payins.findById(id)));
    if (!payin || !canSee(actor, payin.payerId)) throw new ApplicationError('NOT_FOUND', 'Pay-in not found');
    return toPayinView(payin);
  }
}
