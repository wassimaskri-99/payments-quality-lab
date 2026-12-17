import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';

/** Wire format on Kafka: contracts/events/payment-event.schema.json (dates as ISO strings). */
export interface PaymentEventMessage {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: string;
  readonly receivedAt: string;
  readonly source: 'mangopay-webhook';
}

export const toMessage = (e: PaymentEvent): PaymentEventMessage => ({
  eventId: e.eventId,
  type: e.type,
  resourceId: e.resourceId,
  occurredAt: e.occurredAt.toISOString(),
  receivedAt: e.receivedAt.toISOString(),
  source: e.source,
});
