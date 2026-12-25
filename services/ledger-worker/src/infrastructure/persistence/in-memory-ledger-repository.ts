import {
  alreadyBooked,
  type LedgerRepository,
  type LedgerTotal,
  MAX_LISTED,
  type ProcessedEvent,
  type RecordedEvent,
  type RecordOutcome,
} from '../../application/ports/ledger-repository.js';
import type { LedgerEntry } from '../../domain/ledger.js';

/**
 * Ledger of one process (PERSISTENCE=memory): empty again after a restart. Kafka does not give back what was read before, since the
 * offsets are committed: only the messages that come next, or not committed yet, are in it.
 */
export class InMemoryLedgerRepository implements LedgerRepository {
  private readonly events = new Map<string, ProcessedEvent>();
  readonly entries: LedgerEntry[] = [];

  record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<RecordOutcome> {
    if (this.events.has(event.eventId)) return Promise.resolve('duplicate');
    this.events.set(event.eventId, event);
    if (entry && this.isBooked(entry)) return Promise.resolve(alreadyBooked(entry));
    if (entry) this.entries.push(entry);
    return Promise.resolve('recorded');
  }

  /** One credit for each pay-in, one debit for each refund. */
  private isBooked({ direction, payinId, refundId }: LedgerEntry): boolean {
    const booked = this.entries.filter(e => e.direction === direction);
    return booked.some(e => (direction === 'credit' ? e.payinId === payinId : e.refundId === refundId));
  }

  totals(): Promise<readonly LedgerTotal[]> {
    const currencies = [...new Set(this.entries.map(e => e.currency))].sort();
    const sum = (currency: string, direction: LedgerEntry['direction']) =>
      this.entries
        .filter(e => e.currency === currency && e.direction === direction)
        .reduce((total, e) => total + e.amountCents, 0);
    return Promise.resolve(
      currencies.map(currency => ({
        currency,
        credits: sum(currency, 'credit'),
        debits: sum(currency, 'debit'),
      })),
    );
  }

  list(resourceId?: string): Promise<readonly RecordedEvent[]> {
    const events = [...this.events.values()].filter(e => resourceId === undefined || e.resourceId === resourceId);
    return Promise.resolve(events.slice(-MAX_LISTED).map(event => this.withAmount(event)));
  }

  private withAmount(event: ProcessedEvent): RecordedEvent {
    const entry = this.entries.find(e => e.eventId === event.eventId);
    if (!entry) return event;
    const { amountCents: value, currency, direction } = entry;
    return { ...event, amount: { value, currency }, direction };
  }
}
