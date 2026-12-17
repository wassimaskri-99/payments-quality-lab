import type { FastifyInstance } from 'fastify';
import type { ProviderMode } from '../../config.js';

export function healthRoutes(app: FastifyInstance, deps: { providerMode: ProviderMode; eventBus: () => string }): void {
  app.get('/health', async () => ({ status: 'ok', providerMode: deps.providerMode, eventBus: deps.eventBus() }));
}
