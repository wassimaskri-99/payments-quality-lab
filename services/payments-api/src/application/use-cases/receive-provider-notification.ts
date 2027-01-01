import { type Payin, type PayinOutcome, settlePayin } from '../../domain/payin/payin.js';
import type { PayinId } from '../../domain/payin/value-objects.js';
import {
  announcedResult,
  isAboutRefund,
  type PaymentEvent,
  paymentEventFrom,
  withPayin,
} from '../../domain/payment-event/payment-event.js';
import { notBefore } from '../../domain/shared/not-before.js';
import type { NotificationOutcome, ProviderNotificationCommand } from '../dto/notification.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import type { PayinProvider } from '../ports/payment-provider.js';
import type { PayinRepository } from '../ports/payin-repository.js';
import type { Clock } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import { unconfirmed } from './notification-errors.js';
import { fromProvider } from './provider-call.js';
import type { ReceiveRefundNotification } from './receive-refund-notification.js';

export interface ReceiveProviderNotificationDeps {
  readonly unitOfWork: UnitOfWork;
  readonly provider: Pick<PayinProvider, 'readPayinOutcome'>;
  readonly clock: Clock;
  readonly refundNotifications: Pick<ReceiveRefundNotification, 'execute'>;
  /** Money may have been paid that we cannot credit: its event leaves without a pay-in (docs/adr/0013). */
  readonly onUnknownSuccess: (event: PaymentEvent, ctx: RequestContext) => void;
  /** Announced as paid, and stored as FAILED: nothing changes, but a person must look (docs/adr/0013). */
  readonly onSuccessAfterFailure: (payin: Payin, ctx: RequestContext) => void;
}

interface Received {
  readonly outcome: NotificationOutcome;
  /** The pay-in whose stored result is not the one announced. */
  readonly contradicted?: Payin;
}

/**
 * Use case: accept a Mangopay notification once, apply the result of the pay-in, and leave its event in the outbox.
 * Mangopay retries until it gets a 200 within 2 s, so duplicates (also concurrent ones) are expected.
 * Receipt, status and event are stored together or not at all: a retry after a failure is never lost as a duplicate.
 * The first result stored is final: a notification of the other one changes nothing and leaves no event. One of the same result
 * leaves its own, also after our own reading: the ledger credits a pay-in once (docs/adr/0013).
 * Anybody can call the webhook: a result is only believed when Mangopay itself confirms it (docs/adr/0006).
 */
export class ReceiveProviderNotification {
  constructor(private readonly deps: ReceiveProviderNotificationDeps) {}

  async execute(cmd: ProviderNotificationCommand, ctx: RequestContext): Promise<NotificationOutcome> {
    const event = paymentEventFrom(cmd, this.deps.clock.now());
    if (isAboutRefund(event)) return this.deps.refundNotifications.execute(event, ctx);
    const { unitOfWork, onUnknownSuccess, onSuccessAfterFailure } = this.deps;
    const payin = await unitOfWork.run(({ payins }) => payins.findByProviderPayinId(event.resourceId));
    const outcome = payin && (await this.confirmedOutcome(event, payin, ctx)); // network: outside the unit of work
    const { outcome: accepted, contradicted } = await unitOfWork.run<Received>(async ({ payins, receipts, outbox }) => {
      if (!(await receipts.firstReceipt(event))) return { outcome: 'duplicate' };
      if (!payin) {
        await outbox.add(event, ctx);
        return { outcome: 'published' };
      }
      const current = await settled(payins, payin.id, outcome, event, ctx);
      if (contradicts(event, current)) return { outcome: 'duplicate', contradicted: current };
      const requestId = (await payins.creationRequestId(payin.id)) ?? ctx.requestId;
      await outbox.add(withPayin(event, current), { requestId });
      return { outcome: 'published' };
    });
    if (announcedResult(event) === 'SUCCEEDED') {
      if (!payin && accepted === 'published') onUnknownSuccess(event, ctx);
      if (contradicted) onSuccessAfterFailure(contradicted, ctx);
    }
    return accepted;
  }

  /** What Mangopay says of a pay-in that is announced as ended and that we still think running. */
  private async confirmedOutcome(
    event: PaymentEvent,
    payin: Payin,
    ctx: RequestContext,
  ): Promise<PayinOutcome | undefined> {
    const announced = announcedResult(event);
    if (!announced || payin.status !== 'CREATED') return undefined;
    const outcome = await fromProvider(this.deps.provider.readPayinOutcome(payin.providerPayinId, payin.amount, ctx));
    if (outcome?.status === announced) return outcome;
    // forged, or Mangopay is late on itself: not accepted, so a true notification comes again
    throw unconfirmed();
  }
}

/** Announces another result than the one stored: Mangopay did not confirm it, or too late. */
function contradicts(event: PaymentEvent, { status }: Payin): boolean {
  const announced = announcedResult(event);
  return announced !== undefined && announced !== status;
}

/**
 * The pay-in with its result. Another notification may have settled it first: then what is stored wins.
 * Read as ended, so not asked to Mangopay, and running again now: the notification that ended it was undone (possible
 * in memory only). Refused, so that it comes again: an event with a CREATED pay-in would never credit the ledger.
 */
async function settled(
  payins: PayinRepository,
  id: PayinId,
  outcome: PayinOutcome | undefined,
  event: PaymentEvent,
  ctx: RequestContext,
): Promise<Payin> {
  const stored = await payins.findById(id);
  if (!stored) throw new Error('Pay-in found, then lost'); // pay-ins are never deleted
  if (stored.status !== 'CREATED') return stored;
  if (!outcome) {
    if (announcedResult(event)) throw unconfirmed();
    return stored;
  }
  const ended = settlePayin(stored, outcome, notBefore(stored.createdAt, event.receivedAt));
  if (await payins.changeStatus(ended, 'CREATED', ctx)) return ended;
  return (await payins.findById(id)) ?? stored;
}
