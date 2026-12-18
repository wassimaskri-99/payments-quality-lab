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

/** Storage of the ledger. Append-only: nothing is ever changed or deleted. */
export interface LedgerRepository {
  /**
   * Stores the event, and its entry when it has one: both or none. `duplicate` = this eventId is already
   * stored, nothing written. Rejects with EventRefused when the storage can never accept this event; any
   * other rejection is temporary (read the message again later).
   */
  record(event: ProcessedEvent, entry: LedgerEntry | undefined): Promise<'recorded' | 'duplicate'>;
  /** The latest events (MAX_LISTED at most), oldest first. */
  list(resourceId?: string): Promise<readonly ProcessedEvent[]>;
}

export const MAX_LISTED = 1000;

/** The storage will never accept this event: trying again would block the partition for ever. */
export class EventRefused extends Error {
  constructor(reason: string) {
    super(`refused by the ledger storage (${reason})`);
    this.name = 'EventRefused';
  }
}
