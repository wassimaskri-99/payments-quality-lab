/**
 * Port to the metrics backend (Prometheus in wave 2; a recording fake in unit tests).
 * Only the metrics of docs/quality/kpi-catalogue.md exist, and every label value comes from a closed list:
 * an id, an email or a free text can never become a label (no high cardinality, no personal data).
 */
export type PayinStatusLabel = 'CREATED' | 'SUCCEEDED' | 'FAILED';
export type ProviderOperation =
  'token' | 'create_payer' | 'create_payin' | 'get_payin' | 'create_refund' | 'get_refund';
export type HttpRoute =
  '/health' | '/ready' | '/hooks/mangopay' | '/users' | '/users/{id}' | '/payins' | '/payins/{id}' | 'unmatched';
export type WebhookEventLabel = 'PAYIN_NORMAL_CREATED' | 'PAYIN_NORMAL_SUCCEEDED' | 'PAYIN_NORMAL_FAILED' | 'OTHER';

type NoLabels = Readonly<Record<never, never>>;

export interface MetricLabels {
  readonly payins_total: { readonly status: PayinStatusLabel };
  readonly payin_settlement_seconds: { readonly status: Exclude<PayinStatusLabel, 'CREATED'> };
  readonly http_request_duration_seconds: {
    readonly method: 'GET' | 'POST';
    readonly route: HttpRoute;
    readonly status_class: '2xx' | '4xx' | '5xx';
  };
  readonly provider_attempts_total: {
    readonly operation: ProviderOperation;
    readonly outcome: 'success' | 'retryable_failure' | 'final_failure';
  };
  readonly idempotent_replays_total: { readonly operation: 'create_payer' | 'create_payin' };
  readonly webhooks_deduplicated_total: { readonly event_type: WebhookEventLabel };
  readonly outbox_pending: NoLabels;
  readonly outbox_oldest_age_seconds: NoLabels;
  readonly outbox_published_total: NoLabels;
  readonly reconciliation_gap: { readonly currency: 'EUR' | 'USD' | 'GBP' };
}

export type MetricName = keyof MetricLabels;
export type CounterName =
  | 'payins_total'
  | 'provider_attempts_total'
  | 'idempotent_replays_total'
  | 'webhooks_deduplicated_total'
  | 'outbox_published_total';
export type HistogramName = 'payin_settlement_seconds' | 'http_request_duration_seconds';
export type GaugeName = 'reconciliation_gap' | 'outbox_pending' | 'outbox_oldest_age_seconds';

export interface Metrics {
  /** Adds 1 to a counter. */
  increment<N extends CounterName>(name: N, labels: MetricLabels[N]): void;
  /** Records one duration, in seconds. */
  observe<N extends HistogramName>(name: N, seconds: number, labels: MetricLabels[N]): void;
  /** Sets a gauge to its current value (reconciliation_gap: integer cents). */
  set<N extends GaugeName>(name: N, value: number, labels: MetricLabels[N]): void;
}

interface CatalogueEntry<N extends MetricName> {
  readonly type: 'counter' | 'histogram' | 'gauge';
  readonly labels: readonly (keyof MetricLabels[N])[];
}

/** Runtime copy of the catalogue, checked against docs/quality/kpi-catalogue.md by a unit test. */
export const KPI_CATALOGUE: { readonly [N in MetricName]: CatalogueEntry<N> } = {
  payins_total: { type: 'counter', labels: ['status'] },
  payin_settlement_seconds: { type: 'histogram', labels: ['status'] },
  http_request_duration_seconds: { type: 'histogram', labels: ['method', 'route', 'status_class'] },
  provider_attempts_total: { type: 'counter', labels: ['operation', 'outcome'] },
  idempotent_replays_total: { type: 'counter', labels: ['operation'] },
  webhooks_deduplicated_total: { type: 'counter', labels: ['event_type'] },
  outbox_pending: { type: 'gauge', labels: [] },
  outbox_oldest_age_seconds: { type: 'gauge', labels: [] },
  outbox_published_total: { type: 'counter', labels: [] },
  reconciliation_gap: { type: 'gauge', labels: ['currency'] },
};
