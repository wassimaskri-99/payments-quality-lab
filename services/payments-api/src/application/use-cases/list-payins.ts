import type { PayinStatus } from '../../domain/payin/payin.js';
import type { Actor } from '../dto/actor.js';
import type { Page, PageQuery } from '../dto/page.dto.js';
import type { PayinView } from '../dto/payin.dto.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { payinViews } from './payin-views.js';
import { readPage } from './read-page.js';

export interface ListPayinsQuery extends PageQuery {
  readonly status?: PayinStatus | undefined;
}

/** Use case: the pay-ins of the person who asks, the newest first. An admin is no payer: none. */
export class ListPayins {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  async execute({ status, ...query }: ListPayinsQuery, actor: Actor): Promise<Page<PayinView>> {
    if (actor.role === 'admin') return { items: [] };
    const filter = { payerId: actor.payerId, status };
    return this.unitOfWork.run(async ({ payins, refunds }) => {
      const page = await readPage(query, 'pay_', request => payins.findPage(filter, request));
      return { ...page, items: await payinViews(page.items, refunds) };
    });
  }
}
