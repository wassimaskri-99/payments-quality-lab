import type { LedgerEntry } from '../../domain/ledger.js';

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
}

/**
 * `duplicate`: this eventId is already stored, nothing written. `already-credited`: the event is stored, but another
 * event had already credited the same pay-in, so no entry is written.
 */
export type RecordOutcome = 'recorded' | 'already-credited' | 'duplicate';

/** Storage of the ledger. Append-only: nothing is ever changed or deleted. */
export interface LedgerRepository {
  /**
   * Stores the event, and its entry when it has one: both or none. Rejects with EventRefused when the storage can
   * never accept this event; any other rejection is temporary (read the message again later).
   */
  record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<RecordOutcome>;
  /** The latest events (MAX_LISTED at most), oldest first. */
  list(resourceId?: string): Promise<readonly RecordedEvent[]>;
}

export const MAX_LISTED = 1000;

/** The storage will never accept this event: trying again would block the partition for ever. */
export class EventRefused extends Error {
  constructor(reason: string) {
    super(`refused by the ledger storage (${reason})`);
    this.name = 'EventRefused';
  }
}
