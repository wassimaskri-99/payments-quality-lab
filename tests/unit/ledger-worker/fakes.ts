import type { CounterName, HistogramName, MetricLabels, Metrics } from '@ledger-worker/application/ports/metrics';

export const NOW = new Date('2025-12-17T14:00:03.500Z');
export const clock = { now: () => NOW };

/** Keeps every recorded value, in order. */
export class RecordingMetrics implements Metrics {
  readonly recorded: (readonly [name: string, labels: object, seconds?: number])[] = [];

  increment<N extends CounterName>(name: N, labels: MetricLabels[N]): void {
    this.recorded.push([name, labels]);
  }

  observe<N extends HistogramName>(name: N, seconds: number, labels: MetricLabels[N]): void {
    this.recorded.push([name, labels, seconds]);
  }
}
