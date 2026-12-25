import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';

/** Remembers the notifications already accepted. */
export interface WebhookDedupStore {
  /** true = never seen, now remembered; false = duplicate. Of two simultaneous calls, one gets true. */
  firstReceipt(event: PaymentEvent): Promise<boolean>;
}
