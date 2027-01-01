import type { FastifyInstance } from 'fastify';
import type { ErrorBody } from '../presenters/error.presenter.js';

export interface HealthInfo {
  readonly providerMode: 'mock' | 'sandbox';
  readonly eventBus: () => 'kafka' | 'memory';
  /** true when an event accepted now cannot be lost: durable outbox, or event bus reachable (always without a broker). */
  readonly eventsAccepted: () => Promise<boolean>;
  /** true when the storage answers (always true in memory). */
  readonly storageReady: () => Promise<boolean>;
}

/** /health = the process is up (liveness). /ready = it can do its job (readiness: events accepted, storage reachable). */
export function healthRoutes(app: FastifyInstance, info: HealthInfo): void {
  app.get('/health', { config: { access: 'public' } }, async () => ({
    status: 'ok',
    providerMode: info.providerMode,
    eventBus: info.eventBus(),
  }));

  app.get('/ready', { config: { access: 'public' } }, async (_req, reply) => {
    const [events, storage] = await Promise.all([info.eventsAccepted(), info.storageReady()]);
    if (events && storage) return { status: 'ready', eventBus: info.eventBus() };
    const body: ErrorBody = { code: 'NOT_READY', message: `${events ? 'Storage' : 'Event bus'} unreachable` };
    return reply.code(503).send(body);
  });
}
