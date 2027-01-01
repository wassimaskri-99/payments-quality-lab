import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { KPI_CATALOGUE, type MetricLabels, type Metrics } from '../../application/ports/metrics.js';

type RequestLabels = MetricLabels['http_request_duration_seconds'];

const { method: METHODS, route: ROUTES } = KPI_CATALOGUE.http_request_duration_seconds.labels;

/** The creations that answer with the header Idempotent-Replayed. */
const REPLAYABLE: Partial<Record<RequestLabels['route'], MetricLabels['idempotent_replays_total']['operation']>> = {
  '/users': 'create_payer',
  '/accounts': 'create_account',
  '/payins': 'create_payin',
  '/admin/payins/{id}/refunds': 'create_refund',
};

/** As the contract writes it; never the address received, which can hold an id or anything else. */
function routeOf({ routeOptions }: FastifyRequest): RequestLabels['route'] {
  const template = routeOptions.url?.replace(/:(\w+)/g, '{$1}');
  return ROUTES.find(route => route === template) ?? 'unmatched';
}

function statusClassOf({ statusCode }: FastifyReply): RequestLabels['status_class'] {
  if (statusCode >= 500) return '5xx';
  return statusCode >= 400 ? '4xx' : '2xx';
}

/**
 * Duration of every request that reached the router, and the creations that only repeated a first answer. Measured on the
 * connection: Fastify calls no hook for a caller that leaves before the answer, and those who waited too long are the worst cases.
 */
export function registerRequestMetrics(app: FastifyInstance, metrics: Metrics): void {
  app.addHook('onRequest', (req, reply, done) => {
    let isMeasured = false;
    const measure = (statusClass: RequestLabels['status_class']) => {
      if (isMeasured) return;
      isMeasured = true;
      const route = routeOf(req);
      const method = METHODS.find(known => known === req.method) ?? 'OTHER';
      const labels = { method, route, status_class: statusClass };
      metrics.observe('http_request_duration_seconds', reply.elapsedTime / 1000, labels);
      const operation = REPLAYABLE[route];
      if (operation && reply.getHeader('Idempotent-Replayed') === 'true') {
        metrics.increment('idempotent_replays_total', { operation });
      }
    };
    // `close` also follows `finish`; alone, or first, it is the connection that was cut
    reply.raw.once('finish', () => measure(statusClassOf(reply)));
    reply.raw.once('close', () => measure('aborted'));
    done();
  });
}
