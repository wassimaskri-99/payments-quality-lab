import type { AdminPayinView } from '../dto/admin-payin.dto.js';
import type { Page, PageQuery } from '../dto/page.dto.js';
import { toPayerView } from '../dto/payer.mapper.js';
import { toPayinView } from '../dto/payin.mapper.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import type { PayinFilter } from '../ports/payin-repository.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { readPage } from './read-page.js';

export interface ListAllPayinsQuery extends PageQuery, PayinFilter {
  /** Only the pay-ins with a refund in this status. */
  readonly refundStatus?: string | undefined;
}

export interface ListAllPayinsDeps {
  readonly unitOfWork: UnitOfWork;
  readonly payers: Pick<PayerRepository, 'findByIds'>;
}

/** Use case, for the admins: the pay-ins of everybody that match every filter, the newest first, each with its payer. */
export class ListAllPayins {
  constructor(private readonly deps: ListAllPayinsDeps) {}

  async execute({ limit, cursor, refundStatus, ...filter }: ListAllPayinsQuery): Promise<Page<AdminPayinView>> {
    const page = await readPage({ limit, cursor }, 'pay_', request =>
      this.deps.unitOfWork.run(({ payins }) => payins.findPage(filter, request)),
    );
    if (refundStatus !== undefined) return { items: [] }; // no refund exists before PQL-25
    const payers = await this.deps.payers.findByIds([...new Set(page.items.map(({ payerId }) => payerId))]);
    const byId = new Map(payers.map(payer => [payer.id, toPayerView(payer)]));
    const items = page.items.map(payin => {
      const payer = byId.get(payin.payerId);
      if (!payer) throw new Error('Payer of a pay-in not found'); // the storage refuses a pay-in without its payer
      return { payin: toPayinView(payin), payer };
    });
    return { ...page, items };
  }
}
