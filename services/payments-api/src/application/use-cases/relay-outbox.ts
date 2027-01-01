import type { PaymentEventPublisher } from '../ports/event-publisher.js';
import type { Metrics } from '../ports/metrics.js';
import type { PendingEvents, RelayedBatch } from '../ports/outbox.js';
import { WatchOutbox } from './watch-outbox.js';

export interface RelayOutboxDeps {
  readonly pendingEvents: PendingEvents;
  readonly publisher: PaymentEventPublisher;
  readonly metrics: Metrics;
  readonly batchSize: number;
}

/** Use case: publish one batch of the outbox on the event bus, and report how late it is. */
export class RelayOutbox {
  private readonly watch: WatchOutbox;

  constructor(private readonly deps: RelayOutboxDeps) {
    this.watch = new WatchOutbox(deps);
  }

  async execute(): Promise<RelayedBatch> {
    const { pendingEvents, publisher, metrics, batchSize } = this.deps;
    const batch = await pendingEvents.publishBatch(batchSize, async (event, ctx) => {
      await publisher.publish(event, ctx);
      metrics.increment('outbox_published_total', {});
    });
    await this.watch.execute();
    return batch;
  }
}
