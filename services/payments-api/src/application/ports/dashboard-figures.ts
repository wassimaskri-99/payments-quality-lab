import type { RecentMoves, Waiting } from '../../domain/dashboard/alerts.js';
import type { PayinStatus } from '../../domain/payin/payin.js';
import type { Currency } from '../../domain/payin/value-objects.js';
import type { UnsettledWindow } from './payin-repository.js';
import type { UnsettledRefunds } from './refund-repository.js';

export interface FiguresQuery {
  /** Dates of creation: included, excluded. */
  readonly from: Date;
  readonly to: Date;
  /** The operations without a result that are looked at again: older ones are abandoned. */
  readonly latePayins: Pick<UnsettledWindow, 'from' | 'to'>;
  readonly lateRefunds: Pick<UnsettledRefunds, 'readFrom' | 'askedFrom' | 'to'>;
  /** Excluded: what got its result later is `recent`. */
  readonly settledAfter: Date;
  /** Excluded: older ends say nothing of the notifications of today. Later than the purge of the receipts. */
  readonly endedAfter: Date;
}

/** A number of operations and their sum in integer cents. */
export interface Total {
  readonly count: number;
  readonly value: number;
}

export interface Figures {
  /** Pay-ins created in the period, by their status now. */
  readonly payins: readonly (Total & { readonly currency: Currency; readonly status: PayinStatus })[];
  /** Refunds created in the period that have succeeded. */
  readonly refunds: readonly (Total & { readonly currency: Currency })[];
  /** Whatever the period. */
  readonly payinsWithoutResult: Waiting;
  readonly refundsWithoutResult: Waiting;
  /**
   * For SUCCEEDED and for FAILED, the pay-ins ended since the last one whose result was notified; here, the larger number.
   */
  readonly endedWithoutNotification: number;
  /** Since the beginning: successful pay-ins minus successful refunds, in integer cents. */
  readonly settled: readonly { readonly currency: Currency; readonly value: number; readonly recent: RecentMoves }[];
}

/** Port to the sums of the dashboard, computed by the storage. */
export interface DashboardFigures {
  read(query: FiguresQuery): Promise<Figures>;
}
