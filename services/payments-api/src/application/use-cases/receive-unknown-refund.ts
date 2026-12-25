import { announcedRefundResult, type PaymentEvent } from '../../domain/payment-event/payment-event.js';
import {
  acknowledgeRefund,
  matchRefund,
  type Refund,
  type RefundAtProvider,
  type RefundMatch,
} from '../../domain/refund/refund.js';
import type { NotificationOutcome } from '../dto/notification.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import type { RefundProvider } from '../ports/refund-provider.js';
import type { TransactionalStores, UnitOfWork } from '../ports/unit-of-work.js';
import { unconfirmed } from './notification-errors.js';
import { fromProvider } from './provider-call.js';
import { recordRefund } from './record-refund.js';

export interface ReceiveUnknownRefundDeps {
  readonly unitOfWork: UnitOfWork;
  readonly provider: Pick<RefundProvider, 'findRefund'>;
  /** Money left Mangopay for a refund that we did not ask for: its event leaves without a refund. */
  readonly onUnknownSuccess: (event: PaymentEvent, ctx: RequestContext) => void;
  /** It may be one of these refunds of ours, and nothing says which one: none is changed, a person must look. */
  readonly onUndecided: (event: PaymentEvent, suspects: readonly Refund[], ctx: RequestContext) => void;
}

interface Received {
  readonly outcome: NotificationOutcome;
  readonly match: RefundMatch;
}

/**
 * Use case: the result of a refund is notified, and we do not know its id: the answer of Mangopay was lost, or it is not ours
 * (docs/adr/0015-refunds.md). Mangopay says which pay-in, how much, and for which refund of ours it was asked.
 */
export class ReceiveUnknownRefund {
  constructor(private readonly deps: ReceiveUnknownRefundDeps) {}

  async execute(event: PaymentEvent, ctx: RequestContext): Promise<NotificationOutcome> {
    const { unitOfWork, provider } = this.deps;
    const found = await fromProvider(provider.findRefund(event.resourceId, ctx)); // network: outside the unit of work
    if (!found.result || found.result.status !== announcedRefundResult(event)) throw unconfirmed();
    const received = await unitOfWork.run(stores => receive(event, found, ctx, stores));
    this.tell(received, event, ctx);
    return received.outcome;
  }

  private tell({ outcome, match }: Received, event: PaymentEvent, ctx: RequestContext): void {
    if (outcome === 'duplicate') return; // told the first time
    if (match.kind === 'undecided') this.deps.onUndecided(event, match.suspects, ctx);
    if (match.kind === 'none' && announcedRefundResult(event) === 'SUCCEEDED') this.deps.onUnknownSuccess(event, ctx);
  }
}

/** The receipt comes first: everybody takes the locks in this order. */
async function receive(
  event: PaymentEvent,
  found: RefundAtProvider,
  ctx: RequestContext,
  stores: TransactionalStores,
): Promise<Received> {
  const isFirst = await stores.receipts.firstReceipt(event);
  const match = matchRefund(found, await refundsOfPayin(found.providerPayinId, stores));
  // also when it is not the first: received before, it may have found no refund, or several
  if (match.kind === 'one') return { outcome: await settle(match.refund, found, event, stores), match };
  if (!isFirst) return { outcome: 'duplicate', match };
  await stores.outbox.add(event, ctx);
  return { outcome: 'published', match };
}

/** Locked with their pay-in: two notifications cannot both take the last refund without an id. */
async function refundsOfPayin(
  providerPayinId: string,
  { payins, refunds }: TransactionalStores,
): Promise<readonly Refund[]> {
  const payin = await payins.findByProviderPayinId(providerPayinId);
  if (!payin) return [];
  await payins.lock(payin.id);
  return refunds.findByPayin(payin.id);
}

async function settle(
  refund: Refund,
  found: RefundAtProvider,
  event: PaymentEvent,
  stores: TransactionalStores,
): Promise<NotificationOutcome> {
  if (refund.status !== 'CREATED') return 'duplicate'; // ended meanwhile: its event has left
  if (await recordRefund(acknowledgeRefund(refund, found, event.receivedAt), stores)) return 'published';
  throw unconfirmed(); // changed at this very moment: it comes again, and finds what is stored
}
