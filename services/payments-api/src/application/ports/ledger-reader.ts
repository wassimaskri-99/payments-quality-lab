import type { Currency } from '../../domain/payin/value-objects.js';
import type { RequestContext } from '../dto/request-context.js';

/** Integer cents since the beginning. */
export interface LedgerTotals {
  readonly currency: Currency;
  readonly credits: number;
  readonly debits: number;
}

/** Port to the ledger, another service: read only. */
export interface LedgerReader {
  /** Rejects when it does not answer, or not in time. Never tried again. */
  totals(ctx: RequestContext): Promise<readonly LedgerTotals[]>;
}
