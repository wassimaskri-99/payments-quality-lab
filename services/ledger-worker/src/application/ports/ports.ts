import type { PaymentEventFact } from '../../domain/ledger.js';

/** Raw message as read from the bus (no Kafka types beyond this point). */
export interface IncomingMessage {
  readonly key: string | undefined;
  readonly value: string | undefined;
  readonly partition: number;
  readonly offset: string;
  /** x-request-id header: the request that caused the event (docs/adr/0007-correlation-id.md). */
  readonly requestId?: string | undefined;
  /** How many times an operator has sent it again after a rejection (npm run dlq:replay). */
  readonly replays?: number;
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

/**
 * Port to the metrics backend (Prometheus in wave 2; a recording fake in unit tests).
 * Only the metrics of docs/quality/kpi-catalogue.md exist; label values come from closed lists.
 */
export interface LedgerMetricLabels {
  readonly ledger_entries_total: {
    readonly outcome: 'recorded' | 'no_entry' | 'already_credited' | 'already_debited' | 'duplicate';
  };
  readonly dlq_messages_total: {
    readonly reason: 'invalid_json' | 'schema_violation' | 'key_mismatch' | 'storage_refused';
  };
}

export type LedgerMetricName = keyof LedgerMetricLabels;

export interface Metrics {
  /** Adds 1 to a counter. */
  increment<N extends LedgerMetricName>(name: N, labels: LedgerMetricLabels[N]): void;
}

/** Runtime copy of the catalogue, checked against docs/quality/kpi-catalogue.md by a unit test. */
export const KPI_CATALOGUE: {
  readonly [N in LedgerMetricName]: {
    readonly type: 'counter';
    readonly labels: readonly (keyof LedgerMetricLabels[N])[];
  };
} = {
  ledger_entries_total: { type: 'counter', labels: ['outcome'] },
  dlq_messages_total: { type: 'counter', labels: ['reason'] },
};
