/**
 * Port to the metrics backend. Only the metrics of docs/quality/kpi-catalogue.md exist, and every label value comes from a closed
 * list: an id, an email or a free text can never become a label (no high cardinality, no personal data).
 */
interface CatalogueEntry {
  readonly type: 'counter' | 'histogram' | 'gauge';
  /** Each label with all its values. */
  readonly labels: Readonly<Record<string, readonly string[]>>;
}

const RESULTS = ['SUCCEEDED', 'FAILED'] as const;
const STATUSES = ['CREATED', ...RESULTS] as const;

/** The routes of the contract, as it writes them. */
export const HTTP_ROUTES = [
  '/health',
  '/ready',
  '/hooks/mangopay',
  '/users',
  '/users/{id}',
  '/payins',
  '/payins/{id}',
  '/accounts',
  '/account/password',
  '/session',
  '/admin/payins',
  '/admin/payins/{id}',
  '/admin/payins/{id}/refunds',
  '/admin/payers',
  '/admin/dashboard',
  'unmatched',
] as const;

/** Checked against docs/quality/kpi-catalogue.md, types and label values included, by a unit test. */
export const KPI_CATALOGUE = {
  payins_total: { type: 'counter', labels: { status: STATUSES } },
  payins_reconciled_total: { type: 'counter', labels: {} },
  payin_settlement_seconds: { type: 'histogram', labels: { status: RESULTS } },
  refunds_total: { type: 'counter', labels: { status: STATUSES } },
  http_request_duration_seconds: {
    type: 'histogram',
    labels: {
      method: ['GET', 'POST', 'PUT', 'DELETE', 'OTHER'],
      route: HTTP_ROUTES,
      // aborted: the caller left before the whole answer was sent
      status_class: ['2xx', '4xx', '5xx', 'aborted'],
    },
  },
  provider_attempts_total: {
    type: 'counter',
    labels: {
      operation: ['token', 'create_payer', 'create_payin', 'get_payin', 'create_refund', 'get_refund'],
      outcome: ['success', 'retryable_failure', 'final_failure'],
    },
  },
  idempotent_replays_total: {
    type: 'counter',
    labels: { operation: ['create_payer', 'create_account', 'create_payin', 'create_refund'] },
  },
  rate_limited_total: { type: 'counter', labels: { limit: ['creations', 'passwords', 'webhook'] } },
  webhooks_deduplicated_total: {
    type: 'counter',
    labels: {
      event_type: [
        'PAYIN_NORMAL_CREATED',
        'PAYIN_NORMAL_SUCCEEDED',
        'PAYIN_NORMAL_FAILED',
        'PAYIN_REFUND_SUCCEEDED',
        'PAYIN_REFUND_FAILED',
        'OTHER',
      ],
    },
  },
  outbox_pending: { type: 'gauge', labels: {} },
  outbox_oldest_age_seconds: { type: 'gauge', labels: {} },
  outbox_published_total: { type: 'counter', labels: {} },
  reconciliation_gap: { type: 'gauge', labels: { currency: ['EUR', 'USD', 'GBP'] } },
  dashboard_alerts: {
    type: 'gauge',
    labels: {
      alert: [
        'FAILURE_RATE_HIGH',
        'PAYINS_WITHOUT_RESULT',
        'REFUNDS_WITHOUT_RESULT',
        'NOTIFICATIONS_MISSING',
        'LEDGER_GAP',
        'LEDGER_UNAVAILABLE',
      ],
    },
  },
  dashboard_read_timestamp_seconds: { type: 'gauge', labels: {} },
} as const satisfies Readonly<Record<string, CatalogueEntry>>;

type Catalogue = typeof KPI_CATALOGUE;
export type MetricName = keyof Catalogue;
type NamesOf<Type extends CatalogueEntry['type']> = {
  [N in MetricName]: Catalogue[N]['type'] extends Type ? N : never;
}[MetricName];
export type CounterName = NamesOf<'counter'>;
export type HistogramName = NamesOf<'histogram'>;
export type GaugeName = NamesOf<'gauge'>;

type ValuesOf<Labels> = { readonly [L in keyof Labels]: Labels[L] extends readonly (infer V)[] ? V : never };
export type MetricLabels = { readonly [N in MetricName]: ValuesOf<Catalogue[N]['labels']> };
export type ProviderOperation = MetricLabels['provider_attempts_total']['operation'];

export interface Metrics {
  /** Adds 1 to a counter. */
  increment<N extends CounterName>(name: N, labels: MetricLabels[N]): void;
  /** Records one duration, in seconds. */
  observe<N extends HistogramName>(name: N, seconds: number, labels: MetricLabels[N]): void;
  /** Sets a gauge to its current value (reconciliation_gap: integer cents). */
  set<N extends GaugeName>(name: N, value: number, labels: MetricLabels[N]): void;
}
