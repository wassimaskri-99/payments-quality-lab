import type { Currency } from './payment';

export interface Total {
  readonly count: number;
  readonly cents: number;
}

export interface CurrencyTotals {
  readonly currency: Currency;
  /** Payments begun in the period, by what they are now. */
  readonly withoutResult: Total;
  readonly succeeded: Total;
  readonly failed: Total;
  readonly refunded: Total;
}

/** Operations without a result, whatever the period. */
export interface Waiting {
  readonly count: number;
  /** Nobody asks Mangopay any more: a person must look at them. */
  readonly abandoned: number;
}

/** In cents, since the beginning. */
export interface LedgerLine {
  readonly currency: Currency;
  readonly credits: number;
  readonly debits: number;
  /** 0 when the ledger has everything. */
  readonly gap: number;
}

export type Alert =
  | 'FAILURE_RATE_HIGH'
  | 'PAYINS_WITHOUT_RESULT'
  | 'REFUNDS_WITHOUT_RESULT'
  | 'NOTIFICATIONS_MISSING'
  | 'LEDGER_GAP'
  | 'LEDGER_UNAVAILABLE';

export interface Dashboard {
  /** ISO 8601. */
  readonly from: string;
  readonly to: string;
  readonly totals: readonly CurrencyTotals[];
  /** 0 to 1; undefined when no payment of the period is finished. */
  readonly failureRate: number | undefined;
  readonly payments: Waiting;
  readonly refunds: Waiting;
  /** undefined = the ledger does not answer. */
  readonly ledger: readonly LedgerLine[] | undefined;
  readonly alerts: readonly Alert[];
}
