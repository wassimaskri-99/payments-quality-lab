import type { Page, PageQuery } from '../dto/page.dto.js';
import type { PayerView } from '../dto/payer.dto.js';
import { toPayerView } from '../dto/payer.mapper.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import { readPage } from './read-page.js';

export interface ListPayersQuery extends PageQuery {
  /** Exactly this payer. */
  readonly id?: string | undefined;
}

/** Use case, for the admins: the payers, the newest first. */
export class ListPayers {
  constructor(private readonly payers: Pick<PayerRepository, 'findPage'>) {}

  async execute({ id, ...query }: ListPayersQuery): Promise<Page<PayerView>> {
    const page = await readPage(query, 'usr_', request => this.payers.findPage({ id }, request));
    return { ...page, items: page.items.map(toPayerView) };
  }
}
