import { entryFor, type PaymentEventFact } from '../../domain/ledger.js';
import { EventRefused, type LedgerRepository } from '../ports/ledger-repository.js';
import type { DeadLetterPublisher, EventValidator, IncomingMessage } from '../ports/ports.js';

export type ProcessOutcome =
  | { readonly action: 'recorded' }
  | { readonly action: 'duplicate' }
  | { readonly action: 'dead-lettered'; readonly reason: string };

/** Counters since the worker started. */
export interface ProcessingStats {
  readonly processed: number;
  readonly duplicates: number;
  readonly deadLettered: number;
}

/**
 * Use case: one message from payments.events -> ledger, or the dead-letter queue with the reason.
 * Rejects when the ledger is temporarily unavailable: the message must then be read again.
 */
export class ProcessPaymentEvent {
  private counters: ProcessingStats = { processed: 0, duplicates: 0, deadLettered: 0 };

  constructor(
    private readonly ledger: LedgerRepository,
    private readonly validator: EventValidator,
    private readonly deadLetters: DeadLetterPublisher,
  ) {}

  get stats(): ProcessingStats {
    return this.counters;
  }

  async execute(message: IncomingMessage): Promise<ProcessOutcome> {
    const checked = this.check(message);
    if (!checked.ok) return this.deadLetter(message, checked.reason);
    try {
      return await this.record(checked.event, message);
    } catch (error) {
      if (error instanceof EventRefused) return this.deadLetter(message, error.message);
      throw error;
    }
  }

  private async record(event: PaymentEventFact, { partition, offset }: IncomingMessage): Promise<ProcessOutcome> {
    const { eventId, type, resourceId, occurredAt } = event;
    const action = await this.ledger.record(
      { eventId, type, resourceId, occurredAt, partition, offset },
      entryFor(event),
    );
    this.count(action === 'recorded' ? 'processed' : 'duplicates');
    return { action };
  }

  private async deadLetter(message: IncomingMessage, reason: string): Promise<ProcessOutcome> {
    await this.deadLetters.send(message, reason);
    this.count('deadLettered');
    return { action: 'dead-lettered', reason };
  }

  private count(name: keyof ProcessingStats): void {
    this.counters = { ...this.counters, [name]: this.counters[name] + 1 };
  }

  private check(message: IncomingMessage): ReturnType<EventValidator['validate']> {
    let json: unknown;
    try {
      json = JSON.parse(message.value ?? '');
    } catch {
      return { ok: false, reason: 'invalid JSON' };
    }
    const result = this.validator.validate(json);
    if (result.ok && message.key !== result.event.resourceId) {
      return { ok: false, reason: 'message key must equal resourceId' };
    }
    return result;
  }
}
