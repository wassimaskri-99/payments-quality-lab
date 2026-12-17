import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';
import type { RequestContext } from '../dto/request-context.js';

/** Port to the event bus (Kafka). Ordering is guaranteed per resourceId. */
export interface PaymentEventPublisher {
  /** Publishes the event with `ctx.requestId` as correlation header. Rejects when the bus does not take it. */
  publish(event: PaymentEvent, ctx: RequestContext): Promise<void>;
}
