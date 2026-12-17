import type { FastifyInstance } from 'fastify';
import type { ErrorBody } from '../presenters/error.presenter.js';

export interface HealthInfo {
  readonly providerMode: 'mock' | 'sandbox';
  readonly eventBus: () => 'kafka' | 'memory';
  /** true when the event bus would take a message now (always true without a broker). */
  readonly eventBusReady: () => Promise<boolean>;
}

/** /health = the process is up (liveness). /ready = it can do its job (readiness: event bus reachable). */
export function healthRoutes(app: FastifyInstance, info: HealthInfo): void {
  app.get('/health', async () => ({ status: 'ok', providerMode: info.providerMode, eventBus: info.eventBus() }));

  app.get('/ready', async (_req, reply) => {
    if (await info.eventBusReady()) return { status: 'ready', eventBus: info.eventBus() };
    const body: ErrorBody = { code: 'NOT_READY', message: 'Event bus unreachable' };
    return reply.code(503).send(body);
  });
}
