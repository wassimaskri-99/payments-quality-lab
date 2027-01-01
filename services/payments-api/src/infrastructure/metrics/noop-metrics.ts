import type { Metrics } from '../../application/ports/metrics.js';

/** METRICS_PORT not set: nobody reads them. */
export const noopMetrics: Metrics = {
  increment: () => undefined,
  observe: () => undefined,
  set: () => undefined,
};
