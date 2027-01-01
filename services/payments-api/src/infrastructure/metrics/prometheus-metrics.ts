import { Counter, Gauge, Histogram, Registry } from 'prom-client';
import {
  type CounterName,
  type GaugeName,
  type HistogramName,
  KPI_CATALOGUE,
  type MetricLabels,
  type MetricName,
  type Metrics,
} from '../../application/ports/metrics.js';

/** Upper bounds in seconds. The thresholds of docs/quality/slo.md are among them: a bucket is the only thing Prometheus can count. */
const BUCKETS: Readonly<Record<HistogramName, number[]>> = {
  http_request_duration_seconds: [0.01, 0.05, 0.1, 0.3, 1, 2, 2.5, 5, 10, 30, 60],
  payin_settlement_seconds: [1, 5, 15, 60, 300, 900, 1800, 3600, 86_400],
};

/** Every combination of the values of these labels. */
function combinations(labels: Readonly<Record<string, readonly string[]>>): Record<string, string>[] {
  return Object.entries(labels).reduce<Record<string, string>[]>(
    (all, [label, values]) => all.flatMap(one => values.map(value => ({ ...one, [label]: value }))),
    [{}],
  );
}

const HELP = 'See docs/quality/kpi-catalogue.md';

/** Adapter: Metrics port -> prom-client, in a registry of its own (two applications in one process do not mix). */
export class PrometheusMetrics implements Metrics {
  private readonly registry = new Registry();
  private readonly counters = new Map<MetricName, Counter>();
  private readonly histograms = new Map<MetricName, Histogram>();
  private readonly gauges = new Map<MetricName, Gauge>();

  constructor() {
    for (const name of Object.keys(KPI_CATALOGUE) as MetricName[]) this.register(name);
  }

  increment<N extends CounterName>(name: N, labels: MetricLabels[N]): void {
    this.counters.get(name)?.inc(labels);
  }

  observe<N extends HistogramName>(name: N, seconds: number, labels: MetricLabels[N]): void {
    this.histograms.get(name)?.observe(labels, seconds);
  }

  set<N extends GaugeName>(name: N, value: number, labels: MetricLabels[N]): void {
    this.gauges.get(name)?.set(labels, value);
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  /** The text that Prometheus reads. */
  render(): Promise<string> {
    return this.registry.metrics();
  }

  private register(name: MetricName): void {
    const { type, labels } = KPI_CATALOGUE[name];
    const common = { name, help: HELP, labelNames: Object.keys(labels), registers: [this.registry] };
    if (type === 'histogram') {
      const buckets = BUCKETS[name as HistogramName];
      this.histograms.set(name, new Histogram({ ...common, buckets }));
    } else if (type === 'gauge') {
      this.gauges.set(name, new Gauge(common));
    } else {
      const counter = new Counter(common);
      // at 0 from the start: Prometheus sees no increase in a series that appears at 1
      for (const values of combinations(labels)) counter.inc(values, 0);
      this.counters.set(name, counter);
    }
  }
}
