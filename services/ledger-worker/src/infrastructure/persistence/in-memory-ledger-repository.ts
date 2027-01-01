import {
  alreadyBooked,
  type LedgerRepository,
  type LedgerTotal,
  MAX_LISTED,
  type ProcessedEvent,
  type RecordedEvent,
  type RecordOutcome,
} from '../../application/ports/ledger-repository.js';
import { type AccountBalance, balanceOf, type LedgerEntry, type Posting, postingsOf } from '../../domain/ledger.js';

/**
 * Ledger of one process (PERSISTENCE=memory): empty again after a restart. Kafka does not give back what was read before, since the
 * offsets are committed: only the messages that come next, or not committed yet, are in it.
 */
export class InMemoryLedgerRepository implements LedgerRepository {
  private readonly events = new Map<string, ProcessedEvent>();
  readonly entries: LedgerEntry[] = [];
  readonly postings: (Posting & Pick<LedgerEntry, 'eventId'>)[] = [];

  record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<RecordOutcome> {
    if (this.events.has(event.eventId)) return Promise.resolve('duplicate');
    this.events.set(event.eventId, event);
    if (entry && this.isBooked(entry)) return Promise.resolve(alreadyBooked(entry));
    if (entry) this.book(entry);
    return Promise.resolve('recorded');
  }

  private book(entry: LedgerEntry): void {
    this.entries.push(entry);
    this.postings.push(...postingsOf(entry).map(posting => ({ ...posting, eventId: entry.eventId })));
  }

  /** One credit for each pay-in, one debit for each refund. */
  private isBooked({ direction, payinId, refundId }: LedgerEntry): boolean {
    const booked = this.entries.filter(e => e.direction === direction);
    return booked.some(e => (direction === 'credit' ? e.payinId === payinId : e.refundId === refundId));
  }

  totals(): Promise<readonly LedgerTotal[]> {
    return Promise.resolve(sumsByCurrency(this.entries));
  }

  balances(): Promise<readonly AccountBalance[]> {
    const accounts = [...new Set(this.postings.map(p => p.account))].sort();
    return Promise.resolve(
      accounts.flatMap(account =>
        sumsByCurrency(this.postings.filter(p => p.account === account)).map(sums => balanceOf({ account, ...sums })),
      ),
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

/** Credits and debits of each currency, in alphabetical order. */
function sumsByCurrency(
  movements: readonly Pick<Posting, 'currency' | 'direction' | 'amountCents'>[],
): readonly LedgerTotal[] {
  const sum = (currency: string, direction: Posting['direction']) =>
    movements
      .filter(m => m.currency === currency && m.direction === direction)
      .reduce((total, m) => total + m.amountCents, 0);
  const currencies = [...new Set(movements.map(m => m.currency))].sort();
  return currencies.map(currency => ({
    currency,
    credits: sum(currency, 'credit'),
    debits: sum(currency, 'debit'),
  }));
}
