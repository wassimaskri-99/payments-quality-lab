import { PayinId } from '../../domain/payin/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { PayinView } from '../dto/payin.dto.js';
import { toPayinView } from '../dto/payin.mapper.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';

/** Use case: read a pay-in and its status. A malformed id is simply "not found" (no information leak), and never repeated. */
export class GetPayin {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  async execute(rawId: string): Promise<PayinView> {
    const id = PayinId.is(rawId) ? rawId : undefined;
    const payin = id && (await this.unitOfWork.run(({ payins }) => payins.findById(id)));
    if (!payin) throw new ApplicationError('NOT_FOUND', 'Pay-in not found');
    return toPayinView(payin);
  }
}
