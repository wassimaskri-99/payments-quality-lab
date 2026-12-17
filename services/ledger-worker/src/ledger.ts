import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';

// Pure logic of the ledger-worker (no Kafka, no HTTP): decides what to do with one message.
export interface LedgerEntry {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: string;
  readonly partition: number;
  readonly offset: string;
}

export interface IncomingMessage {
  readonly key: string | undefined;
  readonly value: string | undefined;
  readonly partition: number;
  readonly offset: string;
}

export type Decision =
  | { readonly action: 'record'; readonly entry: LedgerEntry }
  | { readonly action: 'skip-duplicate'; readonly eventId: string }
  | { readonly action: 'dead-letter'; readonly reason: string };

interface PaymentEvent {
  eventId: string;
  type: string;
  resourceId: string;
  occurredAt: string;
}

export interface LedgerStats {
  processed: number;
  duplicates: number;
  deadLettered: number;
}

export class Ledger {
  private readonly entries: LedgerEntry[] = [];
  private readonly seen = new Set<string>();
  readonly stats: LedgerStats = { processed: 0, duplicates: 0, deadLettered: 0 };
  private readonly isValid: ValidateFunction<PaymentEvent>;
  private readonly ajv = new Ajv({ allErrors: true });

  constructor(eventSchema: object) {
    addFormats(this.ajv);
    this.isValid = this.ajv.compile<PaymentEvent>(eventSchema);
  }

  /** Decides and applies: record a new event, skip a duplicate, or ask for a dead-letter. */
  accept(message: IncomingMessage): Decision {
    const decision = this.decide(message);
    if (decision.action === 'record') {
      this.seen.add(decision.entry.eventId);
      this.entries.push(decision.entry);
      this.stats.processed++;
    } else if (decision.action === 'skip-duplicate') {
      this.stats.duplicates++;
    } else {
      this.stats.deadLettered++;
    }
    return decision;
  }

  list(resourceId?: string): readonly LedgerEntry[] {
    return resourceId ? this.entries.filter(e => e.resourceId === resourceId) : this.entries;
  }

  private decide(message: IncomingMessage): Decision {
    let event: unknown;
    try {
      event = JSON.parse(message.value ?? '');
    } catch {
      return { action: 'dead-letter', reason: 'invalid JSON' };
    }
    if (!this.isValid(event)) return { action: 'dead-letter', reason: this.ajv.errorsText(this.isValid.errors) };
    if (message.key !== event.resourceId) return { action: 'dead-letter', reason: 'message key must equal resourceId' };
    if (this.seen.has(event.eventId)) return { action: 'skip-duplicate', eventId: event.eventId };
    const { eventId, type, resourceId, occurredAt } = event;
    return {
      action: 'record',
      entry: { eventId, type, resourceId, occurredAt, partition: message.partition, offset: message.offset },
    };
  }
}
