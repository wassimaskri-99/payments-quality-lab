import { createHash } from 'node:crypto';

// Event published on Kafka. Shape: contracts/events/payment-event.schema.json
export interface PaymentEvent {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: string;
  readonly receivedAt: string;
  readonly source: 'mangopay-webhook';
}

/** A Mangopay notification: GET ?EventType=&RessourceId=&Date=<unix seconds> (RessourceId is Mangopay's spelling). */
export interface MangopayNotification {
  readonly EventType: string;
  readonly RessourceId: string;
  readonly Date: string;
}

/** Same notification -> same id: this is what makes duplicates detectable. */
export const eventIdOf = (n: MangopayNotification): string =>
  'evt_' + createHash('sha256').update(`${n.EventType}|${n.RessourceId}|${n.Date}`).digest('hex').slice(0, 24);

export function toPaymentEvent(n: MangopayNotification, now: Date = new Date()): PaymentEvent {
  return {
    eventId: eventIdOf(n),
    type: n.EventType,
    resourceId: n.RessourceId,
    occurredAt: new Date(Number(n.Date) * 1000).toISOString(),
    receivedAt: now.toISOString(),
    source: 'mangopay-webhook',
  };
}
