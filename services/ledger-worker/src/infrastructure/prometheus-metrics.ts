import { Counter, Histogram, Registry } from 'prom-client';
import {
  type CounterName,
  type HistogramName,
  KPI_CATALOGUE,
  type MetricLabels,
  type Metrics,
} from '../application/ports/metrics.js';

/** Upper bounds in seconds. 60 is the threshold of docs/quality/slo.md: a bucket is the only thing Prometheus can count. */
const DELAY_BUCKETS = [0.5, 1, 2.5, 5, 10, 30, 60, 300, 1800];
const HELP = 'See docs/quality/kpi-catalogue.md';

/** Adapter: Metrics port -> prom-client. */
export class PrometheusMetrics implements Metrics {
  private readonly registry = new Registry();
  private readonly counters: Readonly<Record<CounterName, Counter>>;
  private readonly histograms: Readonly<Record<HistogramName, Histogram>>;

  constructor() {
    const registers = [this.registry];
    this.counters = {
      ledger_entries_total: this.counter('ledger_entries_total'),
      dlq_messages_total: this.counter('dlq_messages_total'),
    };
    const delay = { name: 'ledger_delay_seconds', help: HELP, buckets: DELAY_BUCKETS, registers };
    this.histograms = { ledger_delay_seconds: new Histogram(delay) };
  }

  increment<N extends CounterName>(name: N, labels: MetricLabels[N]): void {
    this.counters[name].inc(labels);
  }

  observe<N extends HistogramName>(name: N, seconds: number, labels: MetricLabels[N]): void {
    this.histograms[name].observe(labels, seconds);
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  /** The text that Prometheus reads. */
  render(): Promise<string> {
    return this.registry.metrics();
  }

  /** At 0 from the start: Prometheus sees no increase in a series that appears at 1. */
  private counter(name: CounterName): Counter {
    const [[label, values] = ['', []]] = Object.entries<readonly string[]>(KPI_CATALOGUE[name].labels);
    const counter = new Counter({ name, help: HELP, labelNames: [label], registers: [this.registry] });
    for (const value of values) counter.inc({ [label]: value }, 0);
    return counter;
  }
}
