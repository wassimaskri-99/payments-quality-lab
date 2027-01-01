import type { Refund } from '../domain/refund';
import type { AdminGateway, RefundOrder } from './admin-gateway';
import type { FailureKind, PaymentsFailure } from './payments-gateway';
import type { RefundIntention, RefundIntentions } from './refund-intentions';
import { resultOf } from './result';

export type RefundOutcome =
  | { readonly kind: 'recorded'; readonly refund: Refund }
  /** The answer to an earlier try, whose refund was already on the page: nothing new was asked. */
  | { readonly kind: 'alreadyRecorded'; readonly refund: Refund }
  | { readonly kind: 'failed'; readonly failure: PaymentsFailure };

/** The API has decided that there is no refund under this key. After anything else, there may be one. */
const NO_REFUND: readonly FailureKind[] = ['refused', 'notFound', 'notRefundable', 'aboveLeft', 'keyReused'];
/** Far more than an admin leaves without an answer; the storage of a browser is not endless. */
const MAX_INTENTIONS = 50;

/**
 * Use case: give money back once. The money leaves as soon as it is asked, so an intention (this payment, this amount)
 * keeps one key from the first click until an answer: double click, lost answer, session over, page reloaded.
 */
export class RefundPayment {
  constructor(
    private readonly gateway: AdminGateway,
    private readonly intentions: RefundIntentions,
    private readonly newKey: () => string,
  ) {}

  /** The amount of a refund of this payment that was asked and never answered. */
  unanswered(paymentId: string): number | undefined {
    return this.intentions
      .read()
      .filter(kept => kept.paymentId === paymentId)
      .at(-1)?.amountInCents;
  }

  /** `shown`: the refunds the admin saw when confirming. */
  async execute(order: RefundOrder, shown: readonly Refund[]): Promise<RefundOutcome> {
    const intention = this.intentionFor(order);
    const result = await resultOf(this.gateway.refund(order, intention.key));
    if (result.kind === 'failed') {
      if (NO_REFUND.includes(result.failure.kind)) this.forget(intention);
      return result;
    }
    this.forget(intention);
    const refund = result.value;
    return { kind: shown.some(({ id }) => id === refund.id) ? 'alreadyRecorded' : 'recorded', refund };
  }

  private intentionFor({ paymentId, amountInCents }: RefundOrder): RefundIntention {
    const kept = this.intentions.read();
    const earlier = kept.find(known => known.paymentId === paymentId && known.amountInCents === amountInCents);
    if (earlier) return earlier;
    const intention = { paymentId, amountInCents, key: this.newKey() };
    this.intentions.write([...kept, intention].slice(-MAX_INTENTIONS));
    return intention;
  }

  private forget({ key }: RefundIntention): void {
    this.intentions.write(this.intentions.read().filter(kept => kept.key !== key));
  }
}
