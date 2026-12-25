import type { RequestContext } from '../../application/dto/request-context.js';
import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';

/** Wire format on Kafka: contracts/events/payment-event.schema.json (dates as ISO strings). */
export interface PaymentEventMessage {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: string;
  readonly receivedAt: string;
  readonly source: 'mangopay-webhook';
  readonly payin?: NonNullable<PaymentEvent['payin']>;
  readonly refund?: NonNullable<PaymentEvent['refund']>;
}

export const toMessage = (e: PaymentEvent): PaymentEventMessage => ({
  eventId: e.eventId,
  type: e.type,
  resourceId: e.resourceId,
  occurredAt: e.occurredAt.toISOString(),
  receivedAt: e.receivedAt.toISOString(),
  source: e.source,
  ...(e.payin === undefined ? {} : { payin: e.payin }),
  ...(e.refund === undefined ? {} : { refund: e.refund }),
});

export const fromMessage = (m: PaymentEventMessage): PaymentEvent => ({
  ...m,
  occurredAt: new Date(m.occurredAt),
  receivedAt: new Date(m.receivedAt),
});

/** Kafka headers: content-type and x-request-id (correlation, docs/adr/0007-correlation-id.md). */
export const headersOf = (ctx: RequestContext) => ({
  'content-type': 'application/json',
  'x-request-id': ctx.requestId,
});
