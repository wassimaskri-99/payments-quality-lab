// Ledger of payment events. Pure: no Kafka, no JSON, no I/O.
export interface PaymentEventFact {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: string;
}

export interface LedgerEntry extends PaymentEventFact {
  readonly partition: number;
  readonly offset: string;
}

export interface LedgerStats {
  processed: number;
  duplicates: number;
  deadLettered: number;
}

export type RecordOutcome = 'recorded' | 'duplicate';

export class Ledger {
  private readonly entries: LedgerEntry[] = [];
  private readonly seen = new Set<string>();
  readonly stats: LedgerStats = { processed: 0, duplicates: 0, deadLettered: 0 };

  /** Records an event once per eventId (Mangopay retries, producer retries and replays are absorbed). */
  record(entry: LedgerEntry): RecordOutcome {
    if (this.seen.has(entry.eventId)) {
      this.stats.duplicates++;
      return 'duplicate';
    }
    this.seen.add(entry.eventId);
    this.entries.push(entry);
    this.stats.processed++;
    return 'recorded';
  }

  noteDeadLetter(): void {
    this.stats.deadLettered++;
  }

  list(resourceId?: string): readonly LedgerEntry[] {
    return resourceId === undefined ? this.entries : this.entries.filter(e => e.resourceId === resourceId);
  }
}
