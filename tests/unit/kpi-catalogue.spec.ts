import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { KPI_CATALOGUE as LEDGER_KPIS } from '@ledger-worker/application/ports/ports';
import { KPI_CATALOGUE as API_KPIS } from '@payments-api/application/ports/metrics';

// docs/quality/kpi-catalogue.md and the Metrics ports must list the same metrics, types and labels.
interface DocumentedMetric {
  readonly name: string;
  readonly type: string;
  readonly labels: string[];
}

/** Rows of the "Métriques" table: | `name` | type | labels (each label name in backticks) | ... */
function documentedMetrics(): DocumentedMetric[] {
  return readFileSync('docs/quality/kpi-catalogue.md', 'utf8')
    .split('\n')
    .filter(line => /^\| `[a-z_]+` *\|/.test(line))
    .map(line => {
      const [name = '', type = '', labels = ''] = line
        .split('|')
        .slice(1)
        .map(cell => cell.trim());
      const labelNames = [...labels.matchAll(/`([a-z_]+)`/g)].map(m => m[1] ?? '');
      return { name: name.replaceAll('`', ''), type, labels: labelNames };
    });
}

const coded = (): DocumentedMetric[] =>
  Object.entries({ ...API_KPIS, ...LEDGER_KPIS }).map(([name, entry]) => ({
    name,
    type: entry.type,
    labels: entry.labels.map(String),
  }));

const byName = (a: DocumentedMetric, b: DocumentedMetric) => a.name.localeCompare(b.name);

test.describe('KPI catalogue (unit)', () => {
  test('the documented metrics are exactly the ones the Metrics ports accept, with the same type and labels', () => {
    expect(documentedMetrics().sort(byName)).toEqual(coded().sort(byName));
  });

  test('the catalogue has the 12 metrics asked for', () => {
    expect(
      documentedMetrics()
        .map(m => m.name)
        .sort(),
    ).toEqual([
      'dlq_messages_total',
      'http_request_duration_seconds',
      'idempotent_replays_total',
      'ledger_entries_total',
      'outbox_oldest_age_seconds',
      'outbox_pending',
      'outbox_published_total',
      'payin_settlement_seconds',
      'payins_total',
      'provider_attempts_total',
      'reconciliation_gap',
      'webhooks_deduplicated_total',
    ]);
  });
});
