import { PayinId } from '../../domain/payin/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { AdminPayinDetails } from '../dto/admin-payin.dto.js';
import { toPayerView } from '../dto/payer.mapper.js';
import { toRefundView } from '../dto/refund.mapper.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import type { TransactionalStores, UnitOfWork } from '../ports/unit-of-work.js';
import { payinViews } from './payin-views.js';

export interface GetPayinDetailsDeps {
  readonly unitOfWork: UnitOfWork;
  readonly payers: Pick<PayerRepository, 'findById'>;
}

/** Use case, for the admins: one pay-in with its payer and its refunds. A malformed id is simply "not found". */
export class GetPayinDetails {
  constructor(private readonly deps: GetPayinDetailsDeps) {}

  async execute(rawId: string): Promise<AdminPayinDetails> {
    const id = PayinId.is(rawId) ? rawId : undefined;
    const found = id && (await this.deps.unitOfWork.run(stores => read(id, stores)));
    const payer = found && (await this.deps.payers.findById(found.payerId));
    if (!found?.payin || !payer) throw new ApplicationError('NOT_FOUND', 'Pay-in not found');
    return { payin: found.payin, payer: toPayerView(payer), refunds: found.refunds };
  }
}

async function read(id: PayinId, { payins, refunds }: TransactionalStores) {
  const payin = await payins.findById(id);
  if (!payin) return undefined;
  const [view] = await payinViews([payin], refunds);
  return { payerId: payin.payerId, payin: view, refunds: (await refunds.findByPayin(id)).map(toRefundView) };
}
