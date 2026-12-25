import type { PaymentEventPublisher } from '../ports/event-publisher.js';
import type { Metrics } from '../ports/metrics.js';
import type { PendingEvents, RelayedBatch } from '../ports/outbox.js';

export interface RelayOutboxDeps {
  readonly pendingEvents: PendingEvents;
  readonly publisher: PaymentEventPublisher;
  readonly metrics: Metrics;
  readonly batchSize: number;
}

/** Use case: publish one batch of the outbox on the event bus, and report how late it is. */
export class RelayOutbox {
  constructor(private readonly deps: RelayOutboxDeps) {}

  async execute(): Promise<RelayedBatch> {
    const { pendingEvents, publisher, metrics, batchSize } = this.deps;
    const batch = await pendingEvents.publishBatch(batchSize, async (event, ctx) => {
      await publisher.publish(event, ctx);
      metrics.increment('outbox_published_total', {});
    });
    const { pending, oldestAgeSeconds } = await pendingEvents.backlog();
    metrics.set('outbox_pending', pending, {});
    metrics.set('outbox_oldest_age_seconds', oldestAgeSeconds, {});
    return batch;
  }
}
