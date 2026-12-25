import type { AdminPayinView } from '../dto/admin-payin.dto.js';
import type { Page, PageQuery } from '../dto/page.dto.js';
import type { PayerView } from '../dto/payer.dto.js';
import { toPayerView } from '../dto/payer.mapper.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import type { PayinFilter } from '../ports/payin-repository.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { payinViews } from './payin-views.js';
import { readPage } from './read-page.js';

export type ListAllPayinsQuery = PageQuery & PayinFilter;

export interface ListAllPayinsDeps {
  readonly unitOfWork: UnitOfWork;
  readonly payers: Pick<PayerRepository, 'findByIds'>;
}

/** Use case, for the admins: the pay-ins of everybody that match every filter, the newest first, each with its payer. */
export class ListAllPayins {
  constructor(private readonly deps: ListAllPayinsDeps) {}

  async execute({ limit, cursor, ...filter }: ListAllPayinsQuery): Promise<Page<AdminPayinView>> {
    const page = await this.deps.unitOfWork.run(async ({ payins, refunds }) => {
      const { items, ...next } = await readPage({ limit, cursor }, 'pay_', request => payins.findPage(filter, request));
      return { ...next, payerIds: items.map(({ payerId }) => payerId), views: await payinViews(items, refunds) };
    });
    const { payerIds, views, ...next } = page;
    const payers = await this.deps.payers.findByIds([...new Set(payerIds)]);
    const byId = new Map<string, PayerView>(payers.map(payer => [payer.id, toPayerView(payer)]));
    const items = views.map(payin => {
      const payer = byId.get(payin.payerId);
      if (!payer) throw new Error('Payer of a pay-in not found'); // the storage refuses a pay-in without its payer
      return { payin, payer };
    });
    return { items, ...next };
  }
}
