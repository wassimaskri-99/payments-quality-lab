import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import { createPublisher } from './events/event-publisher.js';
import { WebhookHandler } from './events/webhook-handler.js';
import { registerErrorHandling } from './http/error-handler.js';
import { healthRoutes } from './http/routes/health.routes.js';
import { testHookRoutes } from './http/routes/test-hooks.routes.js';
import { usersRoutes } from './http/routes/users.routes.js';
import { webhookRoutes } from './http/routes/webhooks.routes.js';
import { MangopayClient } from './providers/mangopay-client.js';
import { InMemoryUserRepository } from './users/user-repository.js';
import { UserService } from './users/user-service.js';

/** Composition root: the only file that knows every module and wires them together. */
export function buildApp(cfg: AppConfig): FastifyInstance {
  const app = Fastify({
    logger: cfg.logging,
    // Reject unknown fields instead of silently dropping them (Fastify's default is removeAdditional: true)
    ajv: { customOptions: { removeAdditional: false } },
  });

  const publisher = createPublisher(cfg.kafka);
  const users = new UserService(new MangopayClient(cfg.provider), new InMemoryUserRepository());
  const webhooks = new WebhookHandler(publisher, cfg.kafka?.topic ?? 'payments.events');

  registerErrorHandling(app);
  healthRoutes(app, { providerMode: cfg.provider.mode, eventBus: () => publisher.kind });
  usersRoutes(app, { users });
  webhookRoutes(app, { webhooks });
  if (cfg.testHooks) testHookRoutes(app, { users, publisher });

  app.addHook('onClose', async () => publisher.close());
  return app;
}
