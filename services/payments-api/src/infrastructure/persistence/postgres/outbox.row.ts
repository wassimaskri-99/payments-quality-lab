import type { RequestContext } from '../../../application/dto/request-context.js';
import type { RelayFailure } from '../../../application/ports/outbox.js';
import type { PaymentEvent } from '../../../domain/payment-event/payment-event.js';
import { fromMessage, headersOf, type PaymentEventMessage, toMessage } from '../../messaging/payment-event.message.js';

/** The columns of app.outbox the relay reads, as `pg` returns them. Written by toOutboxValues. */
export interface OutboxRow {
  readonly id: string;
  readonly payload: PaymentEventMessage;
  readonly headers: ReturnType<typeof headersOf>;
  readonly attempts: number;
  readonly created_at: Date;
}

/** What the log tells of an event that could not be published: never its payload. */
export const toRelayFailure = (
  { payload, headers, attempts, created_at }: OutboxRow,
  reason: string,
): RelayFailure => ({
  reason,
  eventId: payload.eventId,
  requestId: headers['x-request-id'],
  resourceId: payload.resourceId,
  attempts: attempts + 1,
  waitingSince: created_at,
});

/** aggregate_id, event_type, payload, headers */
export const toOutboxValues = (event: PaymentEvent, ctx: RequestContext): readonly unknown[] => [
  event.resourceId,
  event.type,
  JSON.stringify(toMessage(event)),
  JSON.stringify(headersOf(ctx)),
];

export const toPendingEvent = (row: OutboxRow): { event: PaymentEvent; ctx: RequestContext } => ({
  event: fromMessage(row.payload),
  ctx: { requestId: row.headers['x-request-id'] },
});
