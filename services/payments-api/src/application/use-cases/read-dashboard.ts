import { alertsFor, type Comparison, LEDGER_DELAY_MS } from '../../domain/dashboard/alerts.js';
import type { PayinStatus } from '../../domain/payin/payin.js';
import type { Currency } from '../../domain/payin/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { CurrencyTotals, DashboardQuery, DashboardView, LedgerComparison } from '../dto/dashboard.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import type { DashboardFigures, Figures, Total } from '../ports/dashboard-figures.js';
import type { LedgerReader, LedgerTotals } from '../ports/ledger-reader.js';
import type { Clock } from '../ports/system.js';
import { latePayins } from './reconcile-payins.js';
import { lateRefunds } from './reconcile-refunds.js';

export interface ReadDashboardDeps {
  readonly figures: DashboardFigures;
  /** undefined = no ledger to compare with. */
  readonly ledger: LedgerReader | undefined;
  readonly clock: Clock;
  readonly onLedgerProblem: (error: unknown, ctx: RequestContext) => void;
}

const DAY_MS = 24 * 3_600_000;
/** Less than the shortest retention of the receipts (WEBHOOK_RETENTION_DAYS, 4 days). */
const NOTIFICATIONS_WATCHED_MS = 3 * DAY_MS;
const LONGEST_PERIOD_MS = 90 * DAY_MS;

/** Use case, for the admins: what happened in a period, what waits for a result, and what to look at. */
export class ReadDashboard {
  constructor(private readonly deps: ReadDashboardDeps) {}

  /**
   * The ledger is read first: a result stored between the two readings is then a recent one, not a false gap. When it does not
   * answer, the rest is still there.
   */
  async execute(query: DashboardQuery, ctx: RequestContext): Promise<DashboardView> {
    const now = this.deps.clock.now();
    const { from, to } = periodOf(query, now);
    const recorded = await this.readLedger(ctx);
    const settledAfter = new Date(now.getTime() - LEDGER_DELAY_MS);
    const endedAfter = new Date(now.getTime() - NOTIFICATIONS_WATCHED_MS);
    const limits = { latePayins: latePayins(now), lateRefunds: lateRefunds(now), settledAfter, endedAfter };
    const figures = await this.deps.figures.read({ from, to, ...limits });
    const { payinsWithoutResult, refundsWithoutResult, endedWithoutNotification } = figures;
    const [succeeded, failed] = [countOf(figures, 'SUCCEEDED'), countOf(figures, 'FAILED')];
    const ledger = recorded && compare(figures, recorded);
    const comparisons = ledger?.map(({ currency, gap }) => ({ gap, recent: recentOf(figures, currency) }));
    const waiting = { payinsWithoutResult, refundsWithoutResult };
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      totals: totalsOf(figures),
      ...(succeeded + failed > 0 ? { failureRate: toFourDecimals(failed / (succeeded + failed)) } : {}),
      ...waiting,
      ...(ledger ? { ledger } : {}),
      alerts: alertsFor({ succeeded, failed, ...waiting, endedWithoutNotification, comparisons }),
    };
  }

  private async readLedger(ctx: RequestContext): Promise<readonly LedgerTotals[] | undefined> {
    try {
      return await this.deps.ledger?.totals(ctx);
    } catch (error) {
      this.deps.onLedgerProblem(error, ctx);
      return undefined;
    }
  }
}

function periodOf({ from, to }: DashboardQuery, now: Date): { readonly from: Date; readonly to: Date } {
  const end = to ?? now;
  const start = from ?? new Date(end.getTime() - DAY_MS);
  const length = end.getTime() - start.getTime();
  if (length <= 0 || length > LONGEST_PERIOD_MS) {
    throw new ApplicationError('VALIDATION_ERROR', 'from must be before to, by 90 days at most');
  }
  return { from: start, to: end };
}

const toFourDecimals = (rate: number): number => Math.round(rate * 10_000) / 10_000;

const countOf = ({ payins }: Figures, status: PayinStatus): number =>
  payins.filter(total => total.status === status).reduce((sum, { count }) => sum + count, 0);

const currenciesOf = <C extends string>(...lists: readonly (readonly { readonly currency: C }[])[]): readonly C[] =>
  [...new Set(lists.flat().map(({ currency }) => currency))].sort();

const asTotal = (found: Total | undefined): Total => ({ count: found?.count ?? 0, value: found?.value ?? 0 });

function totalsOf({ payins, refunds }: Figures): readonly CurrencyTotals[] {
  return currenciesOf(payins, refunds).map(currency => {
    const of = (status: PayinStatus) => asTotal(payins.find(p => p.currency === currency && p.status === status));
    return {
      currency,
      created: of('CREATED'),
      succeeded: of('SUCCEEDED'),
      failed: of('FAILED'),
      refunded: asTotal(refunds.find(r => r.currency === currency)),
    };
  });
}

const recentOf = ({ settled }: Figures, currency: Currency): Comparison['recent'] =>
  settled.find(s => s.currency === currency)?.recent ?? { received: 0, given: 0 };

function compare({ settled }: Figures, recorded: readonly LedgerTotals[]): readonly LedgerComparison[] {
  return currenciesOf(settled, recorded).map(currency => {
    const { credits = 0, debits = 0 } = recorded.find(r => r.currency === currency) ?? {};
    const expected = settled.find(s => s.currency === currency)?.value ?? 0;
    return { currency, credits, debits, gap: expected - (credits - debits) };
  });
}
