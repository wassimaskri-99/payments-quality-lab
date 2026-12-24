import {
  type LedgerRepository,
  MAX_LISTED,
  type ProcessedEvent,
  type RecordedEvent,
  type RecordOutcome,
} from '../../application/ports/ledger-repository.js';
import type { LedgerEntry } from '../../domain/ledger.js';

/** Ledger of one process (PERSISTENCE=memory): lost at each restart, then rebuilt only from what Kafka still has. */
export class InMemoryLedgerRepository implements LedgerRepository {
  private readonly events = new Map<string, ProcessedEvent>();
  readonly entries: LedgerEntry[] = [];

  record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<RecordOutcome> {
    if (this.events.has(event.eventId)) return Promise.resolve('duplicate');
    this.events.set(event.eventId, event);
    if (entry && this.isCredited(entry.payinId)) return Promise.resolve('already-credited');
    if (entry) this.entries.push(entry);
    return Promise.resolve('recorded');
  }

  private isCredited(payinId: string): boolean {
    return this.entries.some(e => e.payinId === payinId && e.direction === 'credit');
  }

  list(resourceId?: string): Promise<readonly RecordedEvent[]> {
    const events = [...this.events.values()].filter(e => resourceId === undefined || e.resourceId === resourceId);
    return Promise.resolve(events.slice(-MAX_LISTED).map(event => this.withAmount(event)));
  }

  private withAmount(event: ProcessedEvent): RecordedEvent {
    const entry = this.entries.find(e => e.eventId === event.eventId);
    return entry ? { ...event, amount: { value: entry.amountCents, currency: entry.currency } } : event;
  }
}
