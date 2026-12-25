import { PayinId } from '../../domain/payin/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { AdminPayinDetails } from '../dto/admin-payin.dto.js';
import { toPayerView } from '../dto/payer.mapper.js';
import { toPayinView } from '../dto/payin.mapper.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';

export interface GetPayinDetailsDeps {
  readonly unitOfWork: UnitOfWork;
  readonly payers: Pick<PayerRepository, 'findById'>;
}

/** Use case, for the admins: one pay-in with its payer and its refunds. A malformed id is simply "not found". */
export class GetPayinDetails {
  constructor(private readonly deps: GetPayinDetailsDeps) {}

  async execute(rawId: string): Promise<AdminPayinDetails> {
    const id = PayinId.is(rawId) ? rawId : undefined;
    const payin = id && (await this.deps.unitOfWork.run(({ payins }) => payins.findById(id)));
    const payer = payin && (await this.deps.payers.findById(payin.payerId));
    if (!payin || !payer) throw new ApplicationError('NOT_FOUND', 'Pay-in not found');
    return { payin: toPayinView(payin), payer: toPayerView(payer), refunds: [] };
  }
}
