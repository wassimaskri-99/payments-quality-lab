import type { FastifyInstance } from 'fastify';

export interface HealthInfo {
  readonly providerMode: 'mock' | 'sandbox';
  readonly eventBus: () => 'kafka' | 'memory';
}

export function healthRoutes(app: FastifyInstance, info: HealthInfo): void {
  app.get('/health', async () => ({ status: 'ok', providerMode: info.providerMode, eventBus: info.eventBus() }));
}
