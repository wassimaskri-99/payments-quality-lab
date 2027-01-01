import type { DashboardFigures, Figures, FiguresQuery } from '../../../application/ports/dashboard-figures.js';
import type { RecentMoves, Waiting } from '../../../domain/dashboard/alerts.js';
import type { PostgresDatabase } from './postgres-database.js';
import { OLDEST_REFUND } from './postgres-refund-repository.js';

// float8: a number for `pg`, exact up to 2^53 cents
const SUMS = 'count(*)::int AS count, sum(amount_cents)::float8 AS value';
const PAYINS = `
  SELECT currency, status, ${SUMS} FROM app.payins WHERE created_at >= $1 AND created_at < $2
  GROUP BY currency, status ORDER BY currency, status`;
const REFUNDS = `
  SELECT currency, ${SUMS} FROM app.refunds WHERE created_at >= $1 AND created_at < $2 AND status = 'SUCCEEDED'
  GROUP BY currency ORDER BY currency`;
// the literal 'CREATED': served by ix_payins_unsettled and ix_refunds_unsettled
const LATE_PAYINS = `
  SELECT count(*) FILTER (WHERE created_at >= $1)::int AS count, count(*) FILTER (WHERE created_at < $1)::int AS abandoned
  FROM app.payins WHERE status = 'CREATED' AND created_at <= $2`;
const LATE_REFUNDS = `
  SELECT count(*) FILTER (WHERE created_at >= ${OLDEST_REFUND})::int AS count,
         count(*) FILTER (WHERE created_at < ${OLDEST_REFUND})::int AS abandoned
  FROM app.refunds AS refund WHERE status = 'CREATED' AND created_at <= $3`;
const SETTLED = `
  SELECT currency, sum(cents)::float8 AS value,
         coalesce(sum(cents) FILTER (WHERE cents > 0 AND updated_at > $1), 0)::float8 AS received,
         coalesce(-sum(cents) FILTER (WHERE cents < 0 AND updated_at > $1), 0)::float8 AS given
  FROM (
    SELECT currency, amount_cents AS cents, updated_at FROM app.payins WHERE status = 'SUCCEEDED'
    UNION ALL
    SELECT currency, -amount_cents, updated_at FROM app.refunds WHERE status = 'SUCCEEDED'
  ) AS moved GROUP BY currency ORDER BY currency`;

// a notification for an id of nobody has a receipt too, but no pay-in here: it cannot hide a silence
const WITHOUT_NOTIFICATION = `
  WITH ended AS (
    SELECT status, updated_at, EXISTS (
      SELECT 1 FROM app.webhook_receipts WHERE resource_id = provider_payin_id AND event_type = 'PAYIN_NORMAL_' || status
    ) AS notified
    FROM app.payins WHERE status <> 'CREATED' AND updated_at > $1
  ), last AS (SELECT status, max(updated_at) AS at FROM ended WHERE notified GROUP BY status)
  SELECT count(*)::int AS count FROM ended LEFT JOIN last USING (status)
  WHERE NOT notified AND updated_at > coalesce(last.at, $1) GROUP BY status ORDER BY 1 DESC LIMIT 1`;

type SettledRow = Omit<Figures['settled'][number], 'recent'> & RecentMoves;
const NONE: Waiting = { count: 0, abandoned: 0 };

export class PostgresDashboardFigures implements DashboardFigures {
  constructor(private readonly db: PostgresDatabase) {}

  /** All of it seen at the same moment. */
  read({ from, to, latePayins, lateRefunds, settledAfter, endedAfter }: FiguresQuery): Promise<Figures> {
    return this.db.transaction(async tx => {
      await tx.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const payins = await tx.query<Figures['payins'][number]>(PAYINS, [from, to]);
      const refunds = await tx.query<Figures['refunds'][number]>(REFUNDS, [from, to]);
      const [payinsWithoutResult = NONE] = await tx.query<Waiting>(LATE_PAYINS, [latePayins.from, latePayins.to]);
      const limits = [lateRefunds.askedFrom, lateRefunds.readFrom, lateRefunds.to];
      const [refundsWithoutResult = NONE] = await tx.query<Waiting>(LATE_REFUNDS, limits);
      const [silence] = await tx.query<{ readonly count: number }>(WITHOUT_NOTIFICATION, [endedAfter]);
      const settled = await tx.query<SettledRow>(SETTLED, [settledAfter]);
      return {
        ...{ payins, refunds, payinsWithoutResult, refundsWithoutResult },
        endedWithoutNotification: silence?.count ?? 0,
        settled: settled.map(({ currency, value, received, given }) => ({
          currency,
          value,
          recent: { received, given },
        })),
      };
    });
  }
}
