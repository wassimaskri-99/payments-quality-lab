import Fastify, { type FastifyInstance } from 'fastify';
import { registerErrorPresenter } from '../interface/http/presenters/error.presenter.js';
import { healthRoutes } from '../interface/http/routes/health.routes.js';
import { payersRoutes } from '../interface/http/routes/payers.routes.js';
import { testHookRoutes } from '../interface/http/routes/test-hooks.routes.js';
import { webhookRoutes } from '../interface/http/routes/webhooks.routes.js';
import type { AppConfig } from './config.js';
import { buildContainer } from './container.js';

export function buildApp(cfg: AppConfig): FastifyInstance {
  const app = Fastify({
    logger: cfg.logging,
    // Reject unknown fields instead of silently dropping them (Fastify's default is removeAdditional: true)
    ajv: { customOptions: { removeAdditional: false } },
  });
  const c = buildContainer(cfg);

  registerErrorPresenter(app);
  healthRoutes(app, { providerMode: cfg.provider.mode, eventBus: () => c.publisher.kind });
  payersRoutes(app, { createPayer: c.createPayer, getPayer: c.getPayer });
  webhookRoutes(app, { receive: c.receiveNotification });
  if (cfg.testHooks) testHookRoutes(app, { payers: c.payers, publisher: c.publisher });

  app.addHook('onClose', async () => c.publisher.close());
  return app;
}
