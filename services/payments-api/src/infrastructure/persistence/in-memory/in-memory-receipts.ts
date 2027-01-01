import type { WebhookDedupStore } from '../../../application/ports/webhook-dedup-store.js';
import { announcedResult, type PaymentEvent } from '../../../domain/payment-event/payment-event.js';
import type { Journal } from './journal.js';

/** Notifications accepted by this process (PERSISTENCE=memory). */
export class InMemoryReceipts {
  private readonly receipts = new Map<string, Pick<PaymentEvent, 'type' | 'resourceId' | 'receivedAt'>>();

  in(journal: Journal): WebhookDedupStore {
    return {
      firstReceipt: async event => {
        // a simultaneous duplicate waits for the outcome of the first one, like on a primary key of PostgreSQL
        await journal.lock(`event:${event.eventId}`);
        if (this.receipts.has(event.eventId)) return false;
        const { type, resourceId, receivedAt } = event;
        this.receipts.set(event.eventId, { type, resourceId, receivedAt });
        journal.onRollback(() => this.receipts.delete(event.eventId));
        return true;
      },
      hasResultOf: id =>
        Promise.resolve([...this.receipts.values()].some(r => r.resourceId === id && announcedResult(r) !== undefined)),
    };
  }

  /** Whether a notification of this type was accepted for this resource. */
  has(type: string, resourceId: string): boolean {
    return [...this.receipts.values()].some(r => r.type === type && r.resourceId === resourceId);
  }

  /** Forgets the receipts older than `before`, and returns how many. */
  purge(before: Date): Promise<number> {
    const old = [...this.receipts].filter(([, { receivedAt }]) => receivedAt < before);
    for (const [eventId] of old) this.receipts.delete(eventId);
    return Promise.resolve(old.length);
  }
}
