import type { AccountBalance, LedgerEntry } from '../../domain/ledger.js';

/** An event read from the bus, and where it was read. */
export interface ProcessedEvent {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: Date;
  readonly partition: number;
  readonly offset: string;
}

/** What the ledger tells of an event: with the amount it booked, when it booked one. */
export interface RecordedEvent extends ProcessedEvent {
  readonly amount?: { readonly value: number; readonly currency: string };
  /** With `amount`: credit = pay-in, debit = refund. */
  readonly direction?: LedgerEntry['direction'];
}

/**
 * `duplicate`: this eventId is already stored, nothing written. `already-credited`, `already-debited`: the event is stored,
 * but another event had already credited the same pay-in, or debited the same refund, so no entry is written.
 */
export type RecordOutcome = 'recorded' | 'already-credited' | 'already-debited' | 'duplicate';

/** Sums since the beginning, in integer cents. */
export interface LedgerTotal {
  readonly currency: string;
  readonly credits: number;
  readonly debits: number;
}

/** Storage of the ledger. Append-only: nothing is ever changed or deleted. */
export interface LedgerRepository {
  /**
   * Stores the event, and its entry with its postings (postingsOf) when it has one: all or none. Rejects with EventRefused
   * when the storage can never accept this event; any other rejection is temporary (read the message again later).
   */
  record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<RecordOutcome>;
  /** The latest events (MAX_LISTED at most), oldest first. */
  list(resourceId?: string): Promise<readonly RecordedEvent[]>;
  /** One item for each currency with at least one entry, in alphabetical order. */
  totals(): Promise<readonly LedgerTotal[]>;
  /** One item for each account and currency with at least one posting, by account then currency. */
  balances(): Promise<readonly AccountBalance[]>;
}

/** The outcome of an entry that another event has already made. */
export const alreadyBooked = ({ direction }: LedgerEntry): RecordOutcome =>
  direction === 'credit' ? 'already-credited' : 'already-debited';

export const MAX_LISTED = 1000;

/** The storage will never accept this event: trying again would block the partition for ever. */
export class EventRefused extends Error {
  constructor(reason: string) {
    super(`refused by the ledger storage (${reason})`);
    this.name = 'EventRefused';
  }
}
