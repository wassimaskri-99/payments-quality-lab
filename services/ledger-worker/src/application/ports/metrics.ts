/**
 * Port to the metrics backend. Only the metrics of docs/quality/kpi-catalogue.md exist, and every label value comes from a closed list.
 */
interface CatalogueEntry {
  readonly type: 'counter' | 'histogram';
  /** Each label with all its values. */
  readonly labels: Readonly<Record<string, readonly string[]>>;
}

/** Checked against docs/quality/kpi-catalogue.md, types and label values included, by a unit test. */
export const KPI_CATALOGUE = {
  ledger_entries_total: {
    type: 'counter',
    labels: { outcome: ['recorded', 'no_entry', 'already_credited', 'already_debited', 'duplicate'] },
  },
  dlq_messages_total: {
    type: 'counter',
    labels: { reason: ['invalid_json', 'schema_violation', 'key_mismatch', 'storage_refused'] },
  },
  ledger_delay_seconds: { type: 'histogram', labels: {} },
} as const satisfies Readonly<Record<string, CatalogueEntry>>;

type Catalogue = typeof KPI_CATALOGUE;
export type MetricName = keyof Catalogue;
type NamesOf<Type extends CatalogueEntry['type']> = {
  [N in MetricName]: Catalogue[N]['type'] extends Type ? N : never;
}[MetricName];
export type CounterName = NamesOf<'counter'>;
export type HistogramName = NamesOf<'histogram'>;

type ValuesOf<Labels> = { readonly [L in keyof Labels]: Labels[L] extends readonly (infer V)[] ? V : never };
export type MetricLabels = { readonly [N in MetricName]: ValuesOf<Catalogue[N]['labels']> };
export type DeadLetterReason = MetricLabels['dlq_messages_total']['reason'];

export interface Metrics {
  /** Adds 1 to a counter. */
  increment<N extends CounterName>(name: N, labels: MetricLabels[N]): void;
  /** Records one duration, in seconds. */
  observe<N extends HistogramName>(name: N, seconds: number, labels: MetricLabels[N]): void;
}
