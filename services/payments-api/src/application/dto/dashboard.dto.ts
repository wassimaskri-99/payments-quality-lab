import type { Alert, Waiting } from '../../domain/dashboard/alerts.js';
import type { Total } from '../ports/dashboard-figures.js';
import type { LedgerTotals } from '../ports/ledger-reader.js';

export interface DashboardQuery {
  /** Included. */
  readonly from?: Date | undefined;
  /** Excluded. */
  readonly to?: Date | undefined;
}

export interface CurrencyTotals {
  readonly currency: string;
  readonly created: Total;
  readonly succeeded: Total;
  readonly failed: Total;
  readonly refunded: Total;
}

export interface LedgerComparison extends LedgerTotals {
  /** What the ledger misses. */
  readonly gap: number;
}

export interface DashboardView {
  readonly from: string;
  readonly to: string;
  readonly totals: readonly CurrencyTotals[];
  readonly failureRate?: number;
  readonly payinsWithoutResult: Waiting;
  readonly refundsWithoutResult: Waiting;
  readonly ledger?: readonly LedgerComparison[];
  readonly alerts: readonly Alert[];
}
