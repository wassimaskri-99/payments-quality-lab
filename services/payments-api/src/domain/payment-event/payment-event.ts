import { createHash } from 'node:crypto';
import { DomainError } from '../shared/domain-error.js';
import { isStorable } from '../shared/storable-text.js';

/** A notification as Mangopay sends it (RessourceId is Mangopay's spelling; Date = unix seconds). */
export interface ProviderNotification {
  readonly eventType: string;
  readonly resourceId: string;
  readonly unixDate: number;
}

/** Event published to the rest of the platform. Shape on the wire: contracts/events/payment-event.schema.json */
export interface PaymentEvent {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: Date;
  readonly receivedAt: Date;
  readonly source: 'mangopay-webhook';
}

const EVENT_TYPE = /^[A-Z][A-Z0-9_]{2,63}$/;

/** Same notification -> same id: this is what makes a provider retry detectable as a duplicate. */
export function eventIdOf(n: ProviderNotification): string {
  const digest = createHash('sha256').update(`${n.eventType}|${n.resourceId}|${n.unixDate}`).digest('hex');
  return `evt_${digest.slice(0, 24)}`;
}

export function paymentEventFrom(n: ProviderNotification, receivedAt: Date): PaymentEvent {
  if (!EVENT_TYPE.test(n.eventType)) throw new DomainError('event-type', `Invalid event type: ${n.eventType}`);
  if (n.resourceId.length === 0) throw new DomainError('resource-id', 'Resource id is empty');
  if (!isStorable(n.resourceId))
    throw new DomainError('resource-id', 'Resource id has a character that is not allowed');
  return {
    eventId: eventIdOf(n),
    type: n.eventType,
    resourceId: n.resourceId,
    occurredAt: new Date(n.unixDate * 1000),
    receivedAt,
    source: 'mangopay-webhook',
  };
}
