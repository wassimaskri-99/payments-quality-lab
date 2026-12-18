import type { FastifyInstance } from 'fastify';
import type { ErrorBody } from '../presenters/error.presenter.js';

export interface HealthInfo {
  readonly providerMode: 'mock' | 'sandbox';
  readonly eventBus: () => 'kafka' | 'memory';
  /** true when the event bus would take a message now (always true without a broker). */
  readonly eventBusReady: () => Promise<boolean>;
  /** true when the storage answers (always true in memory). */
  readonly storageReady: () => Promise<boolean>;
}

/** /health = the process is up (liveness). /ready = it can do its job (readiness: event bus and storage reachable). */
export function healthRoutes(app: FastifyInstance, info: HealthInfo): void {
  app.get('/health', async () => ({ status: 'ok', providerMode: info.providerMode, eventBus: info.eventBus() }));

  app.get('/ready', async (_req, reply) => {
    const [eventBus, storage] = await Promise.all([info.eventBusReady(), info.storageReady()]);
    if (eventBus && storage) return { status: 'ready', eventBus: info.eventBus() };
    const body: ErrorBody = { code: 'NOT_READY', message: `${eventBus ? 'Storage' : 'Event bus'} unreachable` };
    return reply.code(503).send(body);
  });
}
