import type { DashboardFigures, Figures, FiguresQuery, Total } from '../../../application/ports/dashboard-figures.js';
import type { Payin, PayinStatus } from '../../../domain/payin/payin.js';
import type { Currency, Money } from '../../../domain/payin/value-objects.js';
import type { Refund } from '../../../domain/refund/refund.js';
import type { PayinTable } from './in-memory-payin-repository.js';
import { type InMemoryRefunds, oldestLookedAt } from './in-memory-refunds.js';

const STATUSES: readonly PayinStatus[] = ['CREATED', 'SUCCEEDED', 'FAILED'];

/** Sums over what this process keeps (PERSISTENCE=memory). */
export class InMemoryDashboardFigures implements DashboardFigures {
  constructor(
    private readonly payins: PayinTable,
    private readonly refunds: Pick<InMemoryRefunds, 'all'>,
  ) {}

  read({ from, to, latePayins, lateRefunds, settledAfter }: FiguresQuery): Promise<Figures> {
    const payins = [...this.payins.values()].map(({ payin }) => payin);
    const refunds = this.refunds.all();
    const inPeriod = ({ createdAt }: Payin | Refund) => createdAt >= from && createdAt < to;
    const given = refunds.filter(({ status }) => status === 'SUCCEEDED');
    const received = payins.filter(({ status }) => status === 'SUCCEEDED');
    const isRecent = ({ updatedAt }: Payin | Refund) => updatedAt > settledAfter;
    const running = { payins: payins.filter(isRunning), refunds: refunds.filter(isRunning) };
    return Promise.resolve({
      payins: STATUSES.flatMap(status =>
        byCurrency(payins.filter(p => inPeriod(p) && p.status === status)).map(total => ({ ...total, status })),
      ),
      refunds: byCurrency(given.filter(inPeriod)),
      payinsWithoutResult: waiting(running.payins, latePayins.to, () => latePayins.from),
      refundsWithoutResult: waiting(running.refunds, lateRefunds.to, r => oldestLookedAt(r, lateRefunds)),
      // a refund always has a pay-in in its currency
      settled: byCurrency(received).map(({ currency, value }) => ({
        currency,
        value: value - centsOf(given, currency),
        recent: {
          received: centsOf(received.filter(isRecent), currency),
          given: centsOf(given.filter(isRecent), currency),
        },
      })),
    });
  }
}

const isRunning = ({ status }: Payin | Refund): boolean => status === 'CREATED';

function waiting<T extends Payin | Refund>(running: readonly T[], late: Date, oldest: (item: T) => Date) {
  const abandoned = running.filter(item => item.createdAt < oldest(item)).length;
  const lateOnes = running.filter(item => item.createdAt <= late && item.createdAt >= oldest(item));
  return { count: lateOnes.length, abandoned };
}

function byCurrency(items: readonly { readonly amount: Money }[]): readonly (Total & { currency: Currency })[] {
  const currencies = [...new Set(items.map(({ amount }) => amount.currency))].sort();
  return currencies.map(currency => {
    const cents = items.filter(({ amount }) => amount.currency === currency).map(({ amount }) => amount.value);
    return { currency, count: cents.length, value: cents.reduce((sum, value) => sum + value, 0) };
  });
}

const centsOf = (items: readonly { readonly amount: Money }[], currency: Currency): number =>
  byCurrency(items).find(total => total.currency === currency)?.value ?? 0;
