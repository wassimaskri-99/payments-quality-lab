import type { PayinId } from '../../domain/payin/value-objects.js';
import type { Refund, RefundId } from '../../domain/refund/refund.js';
import type { PageRequest } from './page-request.js';

/** Dates of creation, all included. */
export interface UnsettledRefunds extends PageRequest {
  /** The oldest one, when Mangopay has given it an id. */
  readonly readFrom: Date;
  /** The oldest one, when it has none. */
  readonly askedFrom: Date;
  readonly to: Date;
}

/** Refunds are never deleted, and their amount never changes: they are the audit of who gave what back. */
export interface RefundRepository {
  /**
   * Stores a new refund; false = its request key is already used, nothing written. The caller holds the lock of the
   * pay-in (PayinRepository.lock), and has checked in the same unit of work what is left of it.
   */
  create(refund: Refund): Promise<boolean>;
  findById(id: RefundId): Promise<Refund | undefined>;
  findByRequestKey(requestKey: string): Promise<Refund | undefined>;
  findByProviderRefundId(providerRefundId: string): Promise<Refund | undefined>;
  /** All the refunds of a pay-in, the oldest first. */
  findByPayin(payinId: PayinId): Promise<readonly Refund[]>;
  /**
   * What Mangopay told of a refund, only if it is still CREATED and has no other id at Mangopay. false = somebody else ended it
   * or gave it its id first, nothing written.
   * Rejects when its id at Mangopay is the one of another refund.
   */
  update(refund: Refund): Promise<boolean>;
  /** Integer cents really given back (SUCCEEDED), for those of these pay-ins that have some. */
  refundedCents(payinIds: readonly PayinId[]): Promise<ReadonlyMap<PayinId, number>>;
  /** Refunds still CREATED, the oldest first. */
  findUnsettled(window: UnsettledRefunds): Promise<readonly Refund[]>;
  /** How many refunds still CREATED are too old to be in `findUnsettled`. */
  countAbandoned(limits: Pick<UnsettledRefunds, 'readFrom' | 'askedFrom'>): Promise<number>;
}
