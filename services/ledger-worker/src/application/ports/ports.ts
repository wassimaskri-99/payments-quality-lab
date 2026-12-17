import type { PaymentEventFact } from '../../domain/ledger.js';

/** Raw message as read from the bus (no Kafka types beyond this point). */
export interface IncomingMessage {
  readonly key: string | undefined;
  readonly value: string | undefined;
  readonly partition: number;
  readonly offset: string;
}

export type ValidationResult =
  { readonly ok: true; readonly event: PaymentEventFact } | { readonly ok: false; readonly reason: string };

/** Checks a message body against contracts/events/payment-event.schema.json. */
export interface EventValidator {
  validate(json: unknown): ValidationResult;
}

export interface DeadLetterPublisher {
  send(message: IncomingMessage, reason: string): Promise<void>;
}
