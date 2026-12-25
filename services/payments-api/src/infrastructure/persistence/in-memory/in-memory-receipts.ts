import type { WebhookDedupStore } from '../../../application/ports/webhook-dedup-store.js';
import type { Journal } from './journal.js';

/** Notifications accepted by this process (PERSISTENCE=memory). */
export class InMemoryReceipts {
  private readonly receipts = new Map<string, Date>();

  in(journal: Journal): WebhookDedupStore {
    return {
      firstReceipt: async event => {
        // a simultaneous duplicate waits for the outcome of the first one, like on a primary key of PostgreSQL
        await journal.lock(`event:${event.eventId}`);
        if (this.receipts.has(event.eventId)) return false;
        this.receipts.set(event.eventId, event.receivedAt);
        journal.onRollback(() => this.receipts.delete(event.eventId));
        return true;
      },
    };
  }

  /** Forgets the receipts older than `before`, and returns how many. */
  purge(before: Date): Promise<number> {
    const old = [...this.receipts].filter(([, receivedAt]) => receivedAt < before);
    for (const [eventId] of old) this.receipts.delete(eventId);
    return Promise.resolve(old.length);
  }
}
