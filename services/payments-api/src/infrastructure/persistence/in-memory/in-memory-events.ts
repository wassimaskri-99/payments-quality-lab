import type { RequestContext } from '../../../application/dto/request-context.js';
import type { Outbox, OutboxBacklog, PendingEvents, RelayedBatch } from '../../../application/ports/outbox.js';
import type { Clock } from '../../../application/ports/system.js';
import type { WebhookDedupStore } from '../../../application/ports/webhook-dedup-store.js';
import type { PaymentEvent } from '../../../domain/payment-event/payment-event.js';
import { failureReason } from '../../messaging/failure-reason.js';
import { systemClock } from '../../system/system.js';
import type { Journal } from './journal.js';

interface PendingEvent {
  readonly event: PaymentEvent;
  readonly ctx: RequestContext;
  readonly addedAt: number;
  attempts: number;
}

/** Receipts and outbox of one process (PERSISTENCE=memory). An event leaves the memory once published. */
export class InMemoryEvents implements PendingEvents {
  private readonly receipts = new Map<string, Date>();
  private pending: PendingEvent[] = [];
  private readonly beingPublished = new Set<PendingEvent>();

  constructor(private readonly clock: Clock = systemClock) {}

  receiptsIn(journal: Journal): WebhookDedupStore {
    return {
      firstReceipt: event => {
        if (this.receipts.has(event.eventId)) return Promise.resolve(false);
        this.receipts.set(event.eventId, event.receivedAt);
        journal.onRollback(() => this.receipts.delete(event.eventId));
        return Promise.resolve(true);
      },
    };
  }

  outboxIn(journal: Journal): Outbox {
    return {
      add: (event, ctx) => {
        // visible to the relay only once the unit of work is committed
        journal.onCommit(() => this.pending.push({ event, ctx, addedAt: this.clock.now().getTime(), attempts: 0 }));
        return Promise.resolve();
      },
    };
  }

  async publishBatch(
    limit: number,
    publish: (event: PaymentEvent, ctx: RequestContext) => Promise<void>,
  ): Promise<RelayedBatch> {
    const batch = this.nextBatch(limit);
    for (const item of batch) this.beingPublished.add(item);
    let published = 0;
    try {
      for (const item of batch) {
        try {
          await publish(item.event, item.ctx);
        } catch (error) {
          item.attempts++;
          return {
            published,
            failure: { reason: failureReason(error), eventId: item.event.eventId, requestId: item.ctx.requestId },
          };
        }
        this.pending = this.pending.filter(other => other !== item);
        published++;
      }
      return { published };
    } finally {
      for (const item of batch) this.beingPublished.delete(item);
    }
  }

  backlog(): Promise<OutboxBacklog> {
    const oldest = this.pending[0];
    const oldestAgeSeconds = oldest ? (this.clock.now().getTime() - oldest.addedAt) / 1000 : 0;
    return Promise.resolve({ pending: this.pending.length, oldestAgeSeconds });
  }

  /** Forgets the receipts older than `before`, and returns how many. */
  purge(before: Date): Promise<number> {
    const old = [...this.receipts].filter(([, receivedAt]) => receivedAt < before);
    for (const [eventId] of old) this.receipts.delete(eventId);
    return Promise.resolve(old.length);
  }

  /** The oldest event of each resource, the least failed first, without those another call is publishing. */
  private nextBatch(limit: number): PendingEvent[] {
    const oldest = new Map<string, PendingEvent>();
    for (const item of this.pending) {
      if (!oldest.has(item.event.resourceId)) oldest.set(item.event.resourceId, item);
    }
    return [...oldest.values()]
      .filter(item => !this.beingPublished.has(item))
      .sort((a, b) => a.attempts - b.attempts)
      .slice(0, limit);
  }
}
