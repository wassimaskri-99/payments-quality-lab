import type { Payin, PayinStatus } from '../../domain/payin/payin.js';
import type { PayinId } from '../../domain/payin/value-objects.js';
import type { RequestContext } from '../dto/request-context.js';

/** Pay-ins and the history of their status. `ctx.requestId` is kept with every change. */
export interface PayinRepository {
  /**
   * Stores a new pay-in (status CREATED) and the first line of its history. When this provider pay-in is
   * already stored for the same payer and amount (a retry after a crash), the stored pay-in is returned.
   * Rejects when it belongs to another payer or amount, or when the payer does not exist.
   */
  create(payin: Payin, ctx: RequestContext): Promise<Payin>;
  findById(id: PayinId): Promise<Payin | undefined>;
  /** X-Request-Id of the request that created this pay-in: its events carry it (docs/adr/0007-correlation-id.md). */
  creationRequestId(id: PayinId): Promise<string | undefined>;
  findByProviderPayinId(providerPayinId: string): Promise<Payin | undefined>;
  /**
   * Stores the status of `payin` and a line of history, only if the stored status is still `from`.
   * false = another request changed it first, nothing written.
   */
  changeStatus(payin: Payin, from: PayinStatus, ctx: RequestContext): Promise<boolean>;
}
