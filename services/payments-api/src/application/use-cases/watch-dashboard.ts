import { KPI_CATALOGUE, type Metrics } from '../ports/metrics.js';
import type { Clock } from '../ports/system.js';
import type { ReadDashboard } from './read-dashboard.js';

export interface WatchDashboardDeps {
  readonly dashboard: Pick<ReadDashboard, 'execute'>;
  readonly metrics: Pick<Metrics, 'set'>;
  readonly clock: Clock;
  readonly newRequestId: () => string;
}

const { alert: ALERTS } = KPI_CATALOGUE.dashboard_alerts.labels;
const { currency: CURRENCIES } = KPI_CATALOGUE.reconciliation_gap.labels;

/**
 * Use case: read the dashboard of the last 24 hours without waiting for an admin, and put its alerts and the gap with the
 * ledger in the metrics. The same rules for both: what wakes somebody up is what the admin then sees (docs/adr/0018).
 */
export class WatchDashboard {
  constructor(private readonly deps: WatchDashboardDeps) {}

  /** Rejects when the figures cannot be read: the metrics keep their last value, and the date of the reading tells it. */
  async execute(): Promise<void> {
    const { dashboard, metrics, clock, newRequestId } = this.deps;
    const { alerts, ledger } = await dashboard.execute({}, { requestId: newRequestId() });
    for (const alert of ALERTS) metrics.set('dashboard_alerts', alerts.includes(alert) ? 1 : 0, { alert });
    // the ledger does not answer: the gap is unknown, not 0, and LEDGER_UNAVAILABLE is raised
    for (const currency of ledger ? CURRENCIES : []) {
      metrics.set('reconciliation_gap', ledger?.find(line => line.currency === currency)?.gap ?? 0, { currency });
    }
    metrics.set('dashboard_read_timestamp_seconds', clock.now().getTime() / 1000, {});
  }
}
