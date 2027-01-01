import type { Metrics } from '../../application/ports/metrics.js';

/** No metrics backend yet: Prometheus comes in wave 2 (docs/quality/kpi-catalogue.md). */
export const noopMetrics: Metrics = {
  increment: () => undefined,
  observe: () => undefined,
  set: () => undefined,
};
