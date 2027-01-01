import { createHash } from 'node:crypto';
import type { Payin, PayinStatus } from '../payin/payin.js';
import type { Money, PayinId } from '../payin/value-objects.js';
import type { Refund, RefundId, RefundStatus } from '../refund/refund.js';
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
  /** Only for a refund of ours, always with its pay-in. */
  readonly refund?: { readonly refundId: RefundId; readonly status: RefundStatus; readonly amount: Money };
}

/** The result a notification announces for a pay-in; undefined = it announces none. */
const ANNOUNCED: Readonly<Record<string, Exclude<PayinStatus, 'CREATED'>>> = {
  PAYIN_NORMAL_SUCCEEDED: 'SUCCEEDED',
  PAYIN_NORMAL_FAILED: 'FAILED',
};
export const announcedResult = (event: Pick<PaymentEvent, 'type'>) => ANNOUNCED[event.type];
/** The types of notification that announce a result. */
export const RESULT_TYPES: readonly string[] = Object.keys(ANNOUNCED);

/** The result a notification announces for a refund; undefined = it announces none. */
const ANNOUNCED_REFUND: Readonly<Record<string, Exclude<RefundStatus, 'CREATED'>>> = {
  PAYIN_REFUND_SUCCEEDED: 'SUCCEEDED',
  PAYIN_REFUND_FAILED: 'FAILED',
};
export const announcedRefundResult = (event: Pick<PaymentEvent, 'type'>) => ANNOUNCED_REFUND[event.type];
/** Its resource is a refund, not a pay-in. */
export const isAboutRefund = ({ type }: Pick<PaymentEvent, 'type'>): boolean => type.startsWith('PAYIN_REFUND_');

export const withPayin = (event: PaymentEvent, { id, status, amount }: Payin): PaymentEvent => ({
  ...event,
  payin: { payinId: id, status, amount },
});

export const withRefund = (event: PaymentEvent, { id, status, amount }: Refund, payin: Payin): PaymentEvent => ({
  ...withPayin(event, payin),
  refund: { refundId: id, status, amount },
});

const EVENT_TYPE = /^[A-Z][A-Z0-9_]{2,63}$/;

/** Same notification -> same id: this is what makes a provider retry detectable as a duplicate. */
export const eventIdOf = (n: ProviderNotification): string => idOf(`${n.eventType}|${n.resourceId}|${n.unixDate}`);

const idOf = (content: string): string => `evt_${createHash('sha256').update(content).digest('hex').slice(0, 24)}`;

/**
 * The event of a result that we read ourselves at Mangopay (docs/adr/0013). Its id is never the id of a notification: one
 * may have been published before, without the pay-in, and the consumers would take this event for its duplicate.
 */
export const readResultEvent = (ended: Payin): PaymentEvent =>
  withPayin(readEvent(`PAYIN_NORMAL_${ended.status}`, ended.providerPayinId, ended.updatedAt), ended);

/** The same for a refund (docs/adr/0015). */
export const readRefundEvent = (ended: Refund & { readonly providerRefundId: string }, payin: Payin): PaymentEvent =>
  withRefund(readEvent(`PAYIN_REFUND_${ended.status}`, ended.providerRefundId, ended.updatedAt), ended, payin);

const readEvent = (type: string, resourceId: string, readAt: Date): PaymentEvent => ({
  eventId: idOf(`read|${type}|${resourceId}`),
  type,
  resourceId,
  occurredAt: readAt,
  receivedAt: readAt,
  source: 'mangopay-webhook',
});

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
