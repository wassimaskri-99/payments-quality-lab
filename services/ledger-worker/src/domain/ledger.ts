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
    readonly amount: Amount;
  };
  /** Only on the events of a refund known by payments-api, always with its pay-in. */
  readonly refund?: {
    readonly refundId: string;
    readonly status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
    readonly amount: Amount;
  };
}

interface Amount {
  readonly value: number;
  readonly currency: 'EUR' | 'USD' | 'GBP';
}

/** A money movement, in integer cents. */
export interface LedgerEntry {
  readonly eventId: string;
  readonly payinId: string;
  /** Always on a debit, never on a credit. */
  readonly refundId?: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly direction: 'credit' | 'debit';
}

/**
 * Money moves only when a pay-in has succeeded (credit of its amount) or a refund has (debit of the amount of the refund):
 * the type and the status must both say so. Any other event moves nothing.
 */
export function entryFor({ eventId, type, payin, refund }: PaymentEventFact): LedgerEntry | undefined {
  if (!payin) return undefined;
  const { payinId } = payin;
  if (type === 'PAYIN_NORMAL_SUCCEEDED' && payin.status === 'SUCCEEDED') {
    return { eventId, payinId, ...cents(payin.amount), direction: 'credit' };
  }
  if (type === 'PAYIN_REFUND_SUCCEEDED' && refund?.status === 'SUCCEEDED') {
    return { eventId, payinId, refundId: refund.refundId, ...cents(refund.amount), direction: 'debit' };
  }
  return undefined;
}

const cents = ({ value, currency }: Amount) => ({ amountCents: value, currency });
