import { entryFor, type LedgerEntry, type PaymentEventFact } from '../../domain/ledger.js';
import { EventRefused, type LedgerRepository, type RecordOutcome } from '../ports/ledger-repository.js';
import type { DeadLetterReason, MetricLabels, Metrics } from '../ports/metrics.js';
import type { Clock, DeadLetterPublisher, EventValidator, IncomingMessage } from '../ports/ports.js';
import { checkMessage } from './check-message.js';

export type ProcessOutcome =
  { readonly action: RecordOutcome } | { readonly action: 'dead-lettered'; readonly reason: string };

/** Counters since the worker started. */
export interface ProcessingStats {
  readonly processed: number;
  readonly duplicates: number;
  readonly deadLettered: number;
}

export interface ProcessPaymentEventDeps {
  readonly ledger: Pick<LedgerRepository, 'record'>;
  readonly validator: EventValidator;
  readonly deadLetters: DeadLetterPublisher;
  readonly metrics: Metrics;
  readonly clock: Clock;
}

interface Refusal {
  readonly reason: string;
  readonly kind: DeadLetterReason;
}

/**
 * Use case: one message from payments.events -> ledger, or the dead-letter queue with the reason.
 * Rejects when the ledger is temporarily unavailable: the message must then be read again.
 */
export class ProcessPaymentEvent {
  private counters: ProcessingStats = { processed: 0, duplicates: 0, deadLettered: 0 };

  constructor(private readonly deps: ProcessPaymentEventDeps) {}

  get stats(): ProcessingStats {
    return this.counters;
  }

  async execute(message: IncomingMessage): Promise<ProcessOutcome> {
    const checked = checkMessage(message, this.deps.validator);
    if (!checked.ok) return this.deadLetter(message, checked);
    try {
      return await this.record(checked.event, message);
    } catch (error) {
      if (error instanceof EventRefused) {
        return this.deadLetter(message, { reason: error.message, kind: 'storage_refused' });
      }
      throw error;
    }
  }

  private async record(event: PaymentEventFact, { partition, offset }: IncomingMessage): Promise<ProcessOutcome> {
    const { eventId, type, resourceId, occurredAt } = event;
    const entry = entryFor(event);
    const action = await this.deps.ledger.record({ eventId, type, resourceId, occurredAt, partition, offset }, entry);
    this.count(action === 'duplicate' ? 'duplicates' : 'processed');
    this.measure(event, entry, action);
    return { action };
  }

  private measure({ receivedAt }: PaymentEventFact, entry: LedgerEntry | undefined, action: RecordOutcome): void {
    const { metrics, clock } = this.deps;
    metrics.increment('ledger_entries_total', { outcome: outcomeOf(entry, action) });
    if (!entry || action !== 'recorded') return;
    // two machines, two clocks: the difference can be negative
    const delayMs = Math.max(0, clock.now().getTime() - receivedAt.getTime());
    // NaN: a date that Date cannot read (a leap second); the money is recorded all the same
    if (!Number.isNaN(delayMs)) metrics.observe('ledger_delay_seconds', delayMs / 1000, {});
  }

  private async deadLetter(message: IncomingMessage, { reason, kind }: Refusal): Promise<ProcessOutcome> {
    const { deadLetters, metrics } = this.deps;
    await deadLetters.send(message, reason);
    metrics.increment('dlq_messages_total', { reason: kind });
    this.count('deadLettered');
    return { action: 'dead-lettered', reason };
  }

  private count(name: keyof ProcessingStats): void {
    this.counters = { ...this.counters, [name]: this.counters[name] + 1 };
  }
}

const OUTCOMES = {
  recorded: 'recorded',
  'already-credited': 'already_credited',
  'already-debited': 'already_debited',
  duplicate: 'duplicate',
} as const satisfies Record<RecordOutcome, string>;

const outcomeOf = (
  entry: LedgerEntry | undefined,
  action: RecordOutcome,
): MetricLabels['ledger_entries_total']['outcome'] => (action === 'recorded' && !entry ? 'no_entry' : OUTCOMES[action]);
