import type { PaymentFilters } from '../domain/payment-filters';
import type { AdminGateway, PaymentWithPayer } from './admin-gateway';
import { type Result, resultOf } from './result';

export interface CollectedPayments {
  readonly items: readonly PaymentWithPayer[];
  /** false = there are others, left out. */
  readonly complete: boolean;
}

/** The most that the API gives in one page. */
const PAGE = 100;
/** 50 calls, one after the other: a file for a spreadsheet, not a copy of the database. */
export const MOST_COLLECTED = 5000;

/** Use case: every payment that matches the filters, to export them. A page that cannot be read fails it all. */
export class CollectPayments {
  constructor(
    private readonly gateway: Pick<AdminGateway, 'searchPayments'>,
    private readonly most = MOST_COLLECTED,
  ) {}

  execute(filters: PaymentFilters): Promise<Result<CollectedPayments>> {
    return resultOf(this.collect(filters));
  }

  private async collect(filters: PaymentFilters): Promise<CollectedPayments> {
    const items: PaymentWithPayer[] = [];
    let after: string | undefined;
    do {
      const page = await this.gateway.searchPayments(filters, after, PAGE);
      items.push(...page.items);
      after = page.next;
    } while (after !== undefined && items.length < this.most);
    return { items: items.slice(0, this.most), complete: after === undefined && items.length <= this.most };
  }
}
