import type { PaymentEvent } from '../../domain/payment-event/payment-event.js';
import type { RequestContext } from '../dto/request-context.js';

/**
 * Where a use case leaves an event to publish, in the same unit of work as the change it describes. `add` resolves only
 * when the event can no longer be lost: stored with the unit of work (PostgreSQL), or already published (memory, where
 * nothing is durable: rejects with EVENT_BUS_UNAVAILABLE when it cannot be published). Call it last.
 */
export interface Outbox {
  /** Several resources in one unit of work: always in the same order (one writer at a time per resource). */
  add(event: PaymentEvent, ctx: RequestContext): Promise<void>;
}

/** Why a batch stopped before its end, and on which event. */
export interface RelayFailure {
  readonly reason: string;
  readonly eventId?: string;
  readonly requestId?: string;
  /** The resource that this event holds back. */
  readonly resourceId?: string;
  /** Failed tries of this event, this one included: an event refused for itself has many, one met by an outage few. */
  readonly attempts?: number;
  readonly waitingSince?: Date;
}

export interface RelayedBatch {
  readonly published: number;
  /** undefined = every event of the batch was published. */
  readonly failure?: RelayFailure;
}

export interface OutboxBacklog {
  readonly pending: number;
  /** 0 when nothing is pending. */
  readonly oldestAgeSeconds: number;
}

/** The other side of the outbox, for the relay. */
export interface PendingEvents {
  /**
   * Passes pending events to `publish`, at most `limit` and one per resource (the oldest), then marks them
   * published. Stops at the first failure: that event stays pending. Several callers never get the same event
   * at the same time. At least once: after a crash, events already published can be passed again.
   */
  publishBatch(
    limit: number,
    publish: (event: PaymentEvent, ctx: RequestContext) => Promise<void>,
  ): Promise<RelayedBatch>;
  backlog(): Promise<OutboxBacklog>;
}
