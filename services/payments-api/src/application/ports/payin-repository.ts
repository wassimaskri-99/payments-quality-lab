import type { Payin, PayinStatus } from '../../domain/payin/payin.js';
import type { Currency, PayinId } from '../../domain/payin/value-objects.js';
import type { RefundStatus } from '../../domain/refund/refund.js';
import type { RequestContext } from '../dto/request-context.js';
import type { PageRequest } from './page-request.js';

/** Where a pay-in stands in the order of creation; the id decides between two pay-ins of the same moment. */
export type PayinPosition = Pick<Payin, 'createdAt' | 'id'>;

export interface UnsettledWindow {
  /** Dates of creation, both included. */
  readonly from: Date;
  readonly to: Date;
  /** Only the pay-ins that come after this one; undefined = from the oldest. */
  readonly after: PayinPosition | undefined;
  readonly limit: number;
}

/** Every filter given must match; undefined = no filter. */
export interface PayinFilter {
  /** Exactly this pay-in, by our id or by the one of the provider. */
  readonly id?: string | undefined;
  readonly payerId?: string | undefined;
  readonly status?: PayinStatus | undefined;
  /** With at least one refund in this status. */
  readonly refundStatus?: RefundStatus | undefined;
  readonly currency?: Currency | undefined;
  /** Integer cents, both included. */
  readonly minAmount?: number | undefined;
  readonly maxAmount?: number | undefined;
  /** Included. */
  readonly createdFrom?: Date | undefined;
  /** Excluded. */
  readonly createdTo?: Date | undefined;
}

/** Pay-ins and the history of their status. `ctx.requestId` is kept with every change. */
export interface PayinRepository {
  /**
   * Stores a new pay-in (status CREATED) and the first line of its history. When this provider pay-in is
   * already stored for the same payer and amount (a retry after a crash), the stored pay-in is returned.
   * Rejects when it belongs to another payer or amount, or when the payer does not exist.
   */
  create(payin: Payin, ctx: RequestContext): Promise<Payin>;
  findById(id: PayinId): Promise<Payin | undefined>;
  /** The same, and no other unit of work can lock it or change it before the end of this one. */
  lock(id: PayinId): Promise<Payin | undefined>;
  /** X-Request-Id of the request that created this pay-in: its events carry it (docs/adr/0007-correlation-id.md). */
  creationRequestId(id: PayinId): Promise<string | undefined>;
  findByProviderPayinId(providerPayinId: string): Promise<Payin | undefined>;
  /**
   * Stores the status of `payin` and a line of history, only if the stored status is still `from`.
   * false = another request changed it first, nothing written.
   */
  changeStatus(payin: Payin, from: PayinStatus, ctx: RequestContext): Promise<boolean>;
  /** The newest first. */
  findPage(filter: PayinFilter, page: PageRequest): Promise<readonly Payin[]>;
  /** Pay-ins still CREATED, the oldest first. */
  findUnsettled(window: UnsettledWindow): Promise<readonly Payin[]>;
  /** How many pay-ins created before this date are still CREATED. */
  countUnsettledBefore(date: Date): Promise<number>;
}
