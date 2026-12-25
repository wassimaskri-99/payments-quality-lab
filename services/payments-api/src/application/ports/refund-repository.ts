import type { PayinId } from '../../domain/payin/value-objects.js';
import type { Refund, RefundId } from '../../domain/refund/refund.js';

/** Refunds are never deleted, and their amount never changes: they are the audit of who gave what back. */
export interface RefundRepository {
  /**
   * Stores a new refund; false = its request key is already used, nothing written. The caller holds the lock of the
   * pay-in (PayinRepository.lock), and has checked in the same unit of work what is left of it.
   */
  create(refund: Refund): Promise<boolean>;
  findById(id: RefundId): Promise<Refund | undefined>;
  findByRequestKey(requestKey: string): Promise<Refund | undefined>;
  /** All the refunds of a pay-in, the oldest first. */
  findByPayin(payinId: PayinId): Promise<readonly Refund[]>;
  /** What Mangopay told of a refund, only if it is still CREATED. false = somebody else ended it first, nothing written. */
  update(refund: Refund): Promise<boolean>;
  /** Integer cents really given back (SUCCEEDED), for those of these pay-ins that have some. */
  refundedCents(payinIds: readonly PayinId[]): Promise<ReadonlyMap<PayinId, number>>;
}
