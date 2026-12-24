import { createHash } from 'node:crypto';
import type { Payin, PayinStatus } from '../payin/payin.js';
import type { Money, PayinId } from '../payin/value-objects.js';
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
  /** Only for a pay-in of ours: what we know, never what the notification says. */
  readonly payin?: { readonly payinId: PayinId; readonly status: PayinStatus; readonly amount: Money };
}

/** The result a notification announces for a pay-in; undefined = it announces none. */
const ANNOUNCED: Readonly<Record<string, Exclude<PayinStatus, 'CREATED'>>> = {
  PAYIN_NORMAL_SUCCEEDED: 'SUCCEEDED',
  PAYIN_NORMAL_FAILED: 'FAILED',
};
export const announcedResult = (event: PaymentEvent) => ANNOUNCED[event.type];

export const withPayin = (event: PaymentEvent, { id, status, amount }: Payin): PaymentEvent => ({
  ...event,
  payin: { payinId: id, status, amount },
});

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
