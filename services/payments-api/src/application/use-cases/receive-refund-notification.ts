import { announcedRefundResult, type PaymentEvent, withRefund } from '../../domain/payment-event/payment-event.js';
import { acknowledgeRefund, type Refund, type RefundResult } from '../../domain/refund/refund.js';
import type { Payin } from '../../domain/payin/payin.js';
import type { NotificationOutcome } from '../dto/notification.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import type { RefundProvider } from '../ports/refund-provider.js';
import type { TransactionalStores, UnitOfWork } from '../ports/unit-of-work.js';
import { unconfirmed } from './notification-errors.js';
import { fromProvider } from './provider-call.js';
import type { ReceiveUnknownRefund } from './receive-unknown-refund.js';

export interface ReceiveRefundNotificationDeps {
  readonly unitOfWork: UnitOfWork;
  readonly provider: Pick<RefundProvider, 'readRefund'>;
  /** For a result about an id that we do not know. */
  readonly unknownRefunds: Pick<ReceiveUnknownRefund, 'execute'>;
  /** Its amount is free again here, and Mangopay says it was given back: nothing changes, but a person must look. */
  readonly onSuccessAfterFailure: (refund: Refund, ctx: RequestContext) => void;
}

interface Received {
  readonly outcome: NotificationOutcome;
  /** Stored as FAILED, and announced as given back. */
  readonly contradicted?: Refund;
}

interface Known {
  readonly refund: Refund;
  readonly payin: Payin;
}

/**
 * Use case: accept a notification about a refund once (docs/adr/0015-refunds.md). It only says "look": Mangopay itself must
 * confirm the result. One event leaves for each result, whoever reads it first: this notification, the request of the
 * admin or the reconciliation.
 */
export class ReceiveRefundNotification {
  constructor(private readonly deps: ReceiveRefundNotificationDeps) {}

  async execute(event: PaymentEvent, ctx: RequestContext): Promise<NotificationOutcome> {
    const { unitOfWork, unknownRefunds } = this.deps;
    const known = await unitOfWork.run(stores => find(event.resourceId, stores));
    if (!known && announcedRefundResult(event)) return unknownRefunds.execute(event, ctx);
    const result = known && (await this.confirmedResult(event, known, ctx)); // network: outside the unit of work
    const { outcome, contradicted } = await unitOfWork.run<Received>(async stores => {
      if (!(await stores.receipts.firstReceipt(event))) return { outcome: 'duplicate' };
      if (known) return accept(event, known, result, stores);
      await stores.outbox.add(event, ctx);
      return { outcome: 'published' };
    });
    if (contradicted) this.deps.onSuccessAfterFailure(contradicted, ctx);
    return outcome;
  }

  /** What Mangopay says of a refund that is announced as ended and that we still think running. */
  private async confirmedResult(event: PaymentEvent, { refund, payin }: Known, ctx: RequestContext) {
    const announced = announcedRefundResult(event);
    if (!announced || refund.status !== 'CREATED') return undefined;
    const { providerPayinId } = payin;
    const query = { providerRefundId: event.resourceId, providerPayinId, amount: refund.amount };
    const result = await fromProvider(this.deps.provider.readRefund(query, ctx));
    if (result?.status === announced) return result;
    throw unconfirmed(); // forged, or Mangopay is late on itself: a true notification comes again
  }
}

async function find(providerRefundId: string, { refunds, payins }: TransactionalStores): Promise<Known | undefined> {
  const refund = await refunds.findByProviderRefundId(providerRefundId);
  const payin = refund && (await payins.findById(refund.payinId));
  return refund && payin && { refund, payin };
}

async function accept(
  event: PaymentEvent,
  { refund, payin }: Known,
  result: RefundResult | undefined,
  { refunds, outbox }: TransactionalStores,
): Promise<Received> {
  if (result) {
    const ended = acknowledgeRefund(refund, { providerRefundId: event.resourceId, result }, event.receivedAt);
    if (await refunds.update(ended)) {
      await outbox.add(withRefund(event, ended, payin), { requestId: refund.requestId });
      return { outcome: 'published' };
    }
    // ended meanwhile: its event has left
  }
  const stored = (await refunds.findById(refund.id)) ?? refund;
  if (announcedRefundResult(event)) {
    // read as ended, running again now: the change was undone (memory only), so this notification must come again
    if (stored.status === 'CREATED') throw unconfirmed();
    const isContradicted = stored.status === 'FAILED' && announcedRefundResult(event) === 'SUCCEEDED';
    return { outcome: 'duplicate', ...(isContradicted ? { contradicted: stored } : {}) };
  }
  await outbox.add(withRefund(event, stored, payin), { requestId: refund.requestId });
  return { outcome: 'published' };
}
