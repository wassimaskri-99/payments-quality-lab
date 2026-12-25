import type { Dashboard, OperationStatus, Payin, Total } from '@checkout-client/client';
import { refunds } from './state';

const DAY_MS = 24 * 3600 * 1000;
const LATE = { payin: 20 * 60_000, refund: 5 * 60_000 };
const CURRENCIES = ['EUR', 'USD', 'GBP'] as const;

const totalOf = (amounts: readonly { readonly value: number }[]): Total => ({
  count: amounts.length,
  value: amounts.reduce((total, { value }) => total + value, 0),
});

/** Without a result for too long. Nothing lives long enough here to be abandoned. */
const waiting = (dates: readonly string[], lateAfterMs: number) => ({
  count: dates.filter(date => Date.parse(date) < Date.now() - lateAfterMs).length,
  abandoned: 0,
});

/** The dashboard of the contract, without a ledger: this stack has no worker. */
export function dashboardOf(all: readonly Payin[], query: URLSearchParams): Dashboard {
  const to = query.get('to') ?? new Date().toISOString();
  const from = query.get('from') ?? new Date(Date.parse(to) - DAY_MS).toISOString();
  const inPeriod = ({ createdAt }: { createdAt: string }) => createdAt >= from && createdAt < to;
  const [payins, given] = [all.filter(inPeriod), refunds.filter(inPeriod)];
  const having = (status: OperationStatus) => payins.filter(payin => payin.status === status);
  const finished = having('SUCCEEDED').length + having('FAILED').length;
  const failureRate = finished === 0 ? undefined : having('FAILED').length / finished;
  const pending = <T extends { status: OperationStatus; createdAt: string }>(items: readonly T[]) =>
    items.filter(({ status }) => status === 'CREATED').map(({ createdAt }) => createdAt);
  const inCurrency = (items: readonly Pick<Payin, 'amount'>[], currency: string) =>
    totalOf(items.map(({ amount }) => amount).filter(amount => amount.currency === currency));
  const totals = CURRENCIES.filter(currency => payins.some(({ amount }) => amount.currency === currency)).map(
    currency => ({
      currency,
      created: inCurrency(having('CREATED'), currency),
      succeeded: inCurrency(having('SUCCEEDED'), currency),
      failed: inCurrency(having('FAILED'), currency),
      refunded: inCurrency(
        given.filter(({ status }) => status === 'SUCCEEDED'),
        currency,
      ),
    }),
  );
  const payinsWithoutResult = waiting(pending(all), LATE.payin);
  const refundsWithoutResult = waiting(pending(refunds), LATE.refund);
  const alerts: Dashboard['alerts'] = [
    ...(finished >= 10 && (failureRate ?? 0) > 0.1 ? (['FAILURE_RATE_HIGH'] as const) : []),
    ...(payinsWithoutResult.count > 0 ? (['PAYINS_WITHOUT_RESULT'] as const) : []),
    ...(refundsWithoutResult.count > 0 ? (['REFUNDS_WITHOUT_RESULT'] as const) : []),
    'LEDGER_UNAVAILABLE',
  ];
  const rate = failureRate === undefined ? {} : { failureRate };
  return { from, to, totals, ...rate, payinsWithoutResult, refundsWithoutResult, alerts };
}
