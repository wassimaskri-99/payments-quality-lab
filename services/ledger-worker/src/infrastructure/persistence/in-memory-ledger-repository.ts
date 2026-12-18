import { type LedgerRepository, MAX_LISTED, type ProcessedEvent } from '../../application/ports/ledger-repository.js';
import type { LedgerEntry } from '../../domain/ledger.js';

/** Ledger of one process (PERSISTENCE=memory): lost at each restart, then rebuilt only from what Kafka still has. */
export class InMemoryLedgerRepository implements LedgerRepository {
  private readonly events = new Map<string, ProcessedEvent>();
  readonly entries: LedgerEntry[] = [];

  record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<'recorded' | 'duplicate'> {
    if (this.events.has(event.eventId)) return Promise.resolve('duplicate');
    this.events.set(event.eventId, event);
    if (entry) this.entries.push(entry);
    return Promise.resolve('recorded');
  }

  list(resourceId?: string): Promise<readonly ProcessedEvent[]> {
    const events = [...this.events.values()].filter(e => resourceId === undefined || e.resourceId === resourceId);
    return Promise.resolve(events.slice(-MAX_LISTED));
  }
}
