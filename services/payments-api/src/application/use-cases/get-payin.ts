import { PayinId } from '../../domain/payin/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { Actor } from '../dto/actor.js';
import type { PayinView } from '../dto/payin.dto.js';
import type { TransactionalStores, UnitOfWork } from '../ports/unit-of-work.js';
import { canSee } from './ownership.js';
import { payinViews } from './payin-views.js';

/**
 * Use case: read a pay-in and its status, its own for a user, any for an admin. An id that is malformed, or of the pay-in of
 * somebody else, is simply "not found" (no information leak), and never repeated.
 */
export class GetPayin {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  async execute(rawId: string, actor: Actor): Promise<PayinView> {
    const id = PayinId.is(rawId) ? rawId : undefined;
    const view = id && (await this.unitOfWork.run(stores => this.read(id, actor, stores)));
    if (!view) throw new ApplicationError('NOT_FOUND', 'Pay-in not found');
    return view;
  }

  private async read(id: PayinId, actor: Actor, { payins, refunds }: TransactionalStores) {
    const payin = await payins.findById(id);
    if (!payin || !canSee(actor, payin.payerId)) return undefined;
    return (await payinViews([payin], refunds))[0];
  }
}
