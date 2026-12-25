import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';

/** Remembers the notifications already accepted. */
export interface WebhookDedupStore {
  /** true = never seen, now remembered; false = duplicate. Of two simultaneous calls, one gets true. */
  firstReceipt(event: PaymentEvent): Promise<boolean>;
  /** Whether a notification that announces the result of this pay-in was accepted (and not purged yet). */
  hasResultOf(providerPayinId: string): Promise<boolean>;
}
