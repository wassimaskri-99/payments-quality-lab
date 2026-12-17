import type { Ledger } from '../../domain/ledger.js';
import type { DeadLetterPublisher, EventValidator, IncomingMessage } from '../ports/ports.js';

export type ProcessOutcome =
  | { readonly action: 'recorded' }
  | { readonly action: 'duplicate' }
  | { readonly action: 'dead-lettered'; readonly reason: string };

/** Use case: one message from payments.events -> ledger, or the dead-letter queue with the reason. */
export class ProcessPaymentEvent {
  constructor(
    private readonly ledger: Ledger,
    private readonly validator: EventValidator,
    private readonly deadLetters: DeadLetterPublisher,
  ) {}

  async execute(message: IncomingMessage): Promise<ProcessOutcome> {
    const reason = this.rejectionReason(message);
    if (reason.rejected) {
      await this.deadLetters.send(message, reason.why);
      this.ledger.noteDeadLetter();
      return { action: 'dead-lettered', reason: reason.why };
    }
    const outcome = this.ledger.record({ ...reason.event, partition: message.partition, offset: message.offset });
    return { action: outcome };
  }

  private rejectionReason(message: IncomingMessage) {
    let json: unknown;
    try {
      json = JSON.parse(message.value ?? '');
    } catch {
      return { rejected: true as const, why: 'invalid JSON' };
    }
    const result = this.validator.validate(json);
    if (!result.ok) return { rejected: true as const, why: result.reason };
    if (message.key !== result.event.resourceId) {
      return { rejected: true as const, why: 'message key must equal resourceId' };
    }
    return { rejected: false as const, event: result.event };
  }
}
