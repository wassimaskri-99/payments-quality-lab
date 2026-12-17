import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';

/** Port to the event bus (Kafka). Ordering is guaranteed per resourceId. */
export interface PaymentEventPublisher {
  publish(event: PaymentEvent): Promise<void>;
}
