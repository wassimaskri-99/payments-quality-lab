import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { startPurge } from '../infrastructure/idempotency/purge-schedule.js';
import { LOG_REDACTION } from '../infrastructure/logging/redaction.js';
import { registerCorrelation, requestIdFrom } from '../interface/http/correlation.js';
import { registerGracefulClose } from '../interface/http/graceful-close.js';
import { registerErrorPresenter } from '../interface/http/presenters/error.presenter.js';
import { healthRoutes } from '../interface/http/routes/health.routes.js';
import { payersRoutes } from '../interface/http/routes/payers.routes.js';
import { testHookRoutes } from '../interface/http/routes/test-hooks.routes.js';
import { webhookRoutes } from '../interface/http/routes/webhooks.routes.js';
import type { AppConfig } from './config.js';
import { buildContainer } from './container.js';

/** Where JSON log lines go (stdout by default; tests pass a stream to read them). */
export interface LogDestination {
  write(line: string): void;
}

export function buildApp(cfg: AppConfig, logDestination?: LogDestination): FastifyInstance {
  const app = Fastify({
    // JSON lines (pino), emails masked, request id in every line of a request; bodies are never logged
    logger: cfg.logging ? { redact: LOG_REDACTION, ...(logDestination ? { stream: logDestination } : {}) } : false,
    genReqId: req => requestIdFrom(req.headers['x-request-id'], randomUUID),
    requestIdLogLabel: 'requestId',
    // Reject unknown fields instead of silently dropping them (Fastify's default is removeAdditional: true).
    // `example` is an OpenAPI keyword of the contract, not a validation rule: declared so ajv strict mode accepts it
    ajv: { customOptions: { removeAdditional: false, keywords: ['example'] } },
  });
  const c = buildContainer(cfg, (problem, reason) => app.log.warn({ reason }, problem));
  const stopPurge = startPurge({
    purge: () => c.idempotency.purgeExpired(),
    intervalMs: cfg.idempotency.purgeIntervalMs,
    onPurged: deleted => app.log.info({ deleted }, 'expired idempotency keys purged'),
    onError: err => app.log.warn({ err }, 'purge of idempotency keys failed, next try at the next interval'),
  });

  registerCorrelation(app);
  registerGracefulClose(app);
  registerErrorPresenter(app);
  healthRoutes(app, {
    providerMode: cfg.provider.mode,
    eventBus: () => c.publisher.kind,
    eventBusReady: () => c.publisher.isReady(),
    storageReady: () => c.storage.isReady(),
  });
  payersRoutes(app, { createPayer: c.createPayer, getPayer: c.getPayer });
  webhookRoutes(app, { receive: c.receiveNotification });
  if (cfg.testHooks) testHookRoutes(app, { payers: c.payers, publisher: c.publisher });

  app.addHook('onClose', async () => {
    stopPurge();
    await Promise.all([c.publisher.close(), c.storage.close()]);
  });
  return app;
}
