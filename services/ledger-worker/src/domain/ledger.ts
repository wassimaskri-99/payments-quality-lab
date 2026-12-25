// What an event of payments.events means for the ledger. Pure: no Kafka, no JSON, no storage.
export interface PaymentEventFact {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: Date;
  /** Only on the events of a pay-in known by payments-api. */
  readonly payin?: {
    readonly payinId: string;
    readonly status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
    readonly amount: { readonly value: number; readonly currency: 'EUR' | 'USD' | 'GBP' };
  };
}

/** A money movement, in integer cents. */
export interface LedgerEntry {
  readonly eventId: string;
  readonly payinId: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly direction: 'credit' | 'debit';
}

/** Money moves only when a pay-in has succeeded: credit of its amount. Any other event moves nothing. */
export function entryFor(event: PaymentEventFact): LedgerEntry | undefined {
  const { payin } = event;
  if (event.type !== 'PAYIN_NORMAL_SUCCEEDED' || payin?.status !== 'SUCCEEDED') return undefined;
  return {
    eventId: event.eventId,
    payinId: payin.payinId,
    amountCents: payin.amount.value,
    currency: payin.amount.currency,
    direction: 'credit',
  };
}
