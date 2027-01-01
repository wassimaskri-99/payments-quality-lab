import type { Metrics } from '../ports/metrics.js';
import type { PendingEvents } from '../ports/outbox.js';

export interface WatchOutboxDeps {
  readonly pendingEvents: Pick<PendingEvents, 'backlog'>;
  readonly metrics: Pick<Metrics, 'set'>;
}

/** Use case: tell how many events wait in the outbox, and for how long. Also without a relay: they then wait for ever. */
export class WatchOutbox {
  constructor(private readonly deps: WatchOutboxDeps) {}

  async execute(): Promise<void> {
    const { pendingEvents, metrics } = this.deps;
    const { pending, oldestAgeSeconds } = await pendingEvents.backlog();
    metrics.set('outbox_pending', pending, {});
    metrics.set('outbox_oldest_age_seconds', oldestAgeSeconds, {});
  }
}
