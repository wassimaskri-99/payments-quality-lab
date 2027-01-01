import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { KPI_CATALOGUE as LEDGER_KPIS } from '@ledger-worker/application/ports/metrics';
import { KPI_CATALOGUE as API_KPIS } from '@payments-api/application/ports/metrics';
import yaml from 'js-yaml';

// docs/quality/kpi-catalogue.md and the Metrics ports must list the same metrics, types, labels and label values.
interface Metric {
  readonly name: string;
  readonly type: string;
  readonly labels: Readonly<Record<string, readonly string[]>>;
}

const contract = yaml.load(readFileSync('contracts/payments-api.yaml', 'utf8')) as {
  paths: Record<string, object>;
  components: { schemas: { Dashboard: { properties: { alerts: { items: { enum: string[] } } } } } };
};
const PATHS = 'les chemins du contrat';

/** "`status` ∈ A, B ; `method` ∈ C" */
function labelsIn(cell: string): Metric['labels'] {
  if (cell === 'aucun') return {};
  return Object.fromEntries(
    cell.split(' ; ').map(label => {
      const [, name = '', values = ''] = /^`([a-z_]+)` ∈ (.+)$/.exec(label) ?? [];
      return [name, values.split(', ').flatMap(value => (value === PATHS ? Object.keys(contract.paths) : [value]))];
    }),
  );
}

/** Rows of the "Métriques" table: | `name` | type | labels | ... */
const documentedMetrics = (): Metric[] =>
  readFileSync('docs/quality/kpi-catalogue.md', 'utf8')
    .split('\n')
    .filter(line => /^\| `[a-z_]+` *\|/.test(line))
    .map(line => {
      const [, name = '', type = '', labels = ''] = line.split('|').map(cell => cell.trim());
      return { name: name.replaceAll('`', ''), type, labels: labelsIn(labels) };
    });

const coded = (): Metric[] =>
  Object.entries({ ...API_KPIS, ...LEDGER_KPIS }).map(([name, { type, labels }]) => ({ name, type, labels }));

const sorted = (metrics: readonly Metric[]) =>
  [...metrics]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ labels, ...metric }) => ({
      ...metric,
      labels: Object.fromEntries(Object.entries(labels).map(([label, values]) => [label, [...values].sort()])),
    }));

test.describe('KPI catalogue (unit)', () => {
  test('the documented metrics are exactly the ones the Metrics ports accept: same types, labels and values', () => {
    expect(sorted(documentedMetrics())).toEqual(sorted(coded()));
  });

  test('the two services never share a name', () => {
    expect(coded()).toHaveLength(Object.keys(API_KPIS).length + Object.keys(LEDGER_KPIS).length);
  });

  test('the catalogue has the 12 metrics asked for, and those added since', () => {
    expect(
      documentedMetrics()
        .map(m => m.name)
        .sort(),
    ).toEqual([
      'dashboard_alerts',
      'dashboard_read_timestamp_seconds',
      'dlq_messages_total',
      'http_request_duration_seconds',
      'idempotent_replays_total',
      'ledger_delay_seconds',
      'ledger_entries_total',
      'outbox_oldest_age_seconds',
      'outbox_pending',
      'outbox_published_total',
      'payin_settlement_seconds',
      'payins_reconciled_total',
      'payins_total',
      'provider_attempts_total',
      'rate_limited_total',
      'reconciliation_gap',
      'refunds_total',
      'webhooks_deduplicated_total',
    ]);
  });

  test('the alerts are those of the dashboard, in the contract', () => {
    const alerts = contract.components.schemas.Dashboard.properties.alerts.items.enum;
    expect([...API_KPIS.dashboard_alerts.labels.alert]).toEqual(alerts);
  });
});
