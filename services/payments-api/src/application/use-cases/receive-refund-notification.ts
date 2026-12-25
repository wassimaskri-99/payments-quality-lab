import { announcedRefundResult, type PaymentEvent, withRefund } from '../../domain/payment-event/payment-event.js';
import { acknowledgeRefund, type Refund, type RefundResult } from '../../domain/refund/refund.js';
import type { Payin } from '../../domain/payin/payin.js';
import type { NotificationOutcome } from '../dto/notification.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import type { RefundProvider } from '../ports/refund-provider.js';
import type { TransactionalStores, UnitOfWork } from '../ports/unit-of-work.js';
import { unconfirmed } from './notification-errors.js';
import { fromProvider } from './provider-call.js';

export interface ReceiveRefundNotificationDeps {
  readonly unitOfWork: UnitOfWork;
  readonly provider: Pick<RefundProvider, 'readRefund'>;
  /** Either made without us, or its id is not stored yet: then the reconciliation finds it. */
  readonly onUnknownSuccess: (event: PaymentEvent, ctx: RequestContext) => void;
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
    const { unitOfWork, onUnknownSuccess } = this.deps;
    const known = await unitOfWork.run(stores => find(event.resourceId, stores));
    const result = known && (await this.confirmedResult(event, known, ctx)); // network: outside the unit of work
    const accepted = await unitOfWork.run<NotificationOutcome>(async stores => {
      if (!(await stores.receipts.firstReceipt(event))) return 'duplicate';
      if (known) return accept(event, known, result, stores);
      await stores.outbox.add(event, ctx);
      return 'published';
    });
    const succeeded = announcedRefundResult(event) === 'SUCCEEDED';
    if (!known && accepted === 'published' && succeeded) onUnknownSuccess(event, ctx);
    return accepted;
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
): Promise<NotificationOutcome> {
  if (result) {
    const ended = acknowledgeRefund(refund, { providerRefundId: event.resourceId, result }, event.receivedAt);
    if (!(await refunds.update(ended))) return 'duplicate'; // ended meanwhile: its event has left
    await outbox.add(withRefund(event, ended, payin), { requestId: refund.requestId });
    return 'published';
  }
  const stored = (await refunds.findById(refund.id)) ?? refund;
  if (announcedRefundResult(event)) {
    // read as ended, running again now: the change was undone (memory only), so this notification must come again
    if (stored.status === 'CREATED') throw unconfirmed();
    return 'duplicate';
  }
  await outbox.add(withRefund(event, stored, payin), { requestId: refund.requestId });
  return 'published';
}
