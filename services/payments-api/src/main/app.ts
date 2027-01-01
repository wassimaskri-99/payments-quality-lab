import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { LOG_REDACTION } from '../infrastructure/logging/redaction.js';
import { requestLine } from '../infrastructure/logging/request-line.js';
import { failureReason } from '../infrastructure/messaging/failure-reason.js';
import { systemClock } from '../infrastructure/system/system.js';
import { registerAccess } from '../interface/http/access.js';
import { answerHeaders, registerAnswerHeaders } from '../interface/http/answer-headers.js';
import { registerCorrelation, requestIdFrom } from '../interface/http/correlation.js';
import { registerGracefulClose } from '../interface/http/graceful-close.js';
import { listenForMetrics } from '../interface/http/metrics-listener.js';
import { registerErrorPresenter } from '../interface/http/presenters/error.presenter.js';
import { registerRateLimits } from '../interface/http/rate-limits.js';
import { registerRequestMetrics } from '../interface/http/request-metrics.js';
import { accountsRoutes } from '../interface/http/routes/accounts.routes.js';
import { adminRoutes } from '../interface/http/routes/admin.routes.js';
import { healthRoutes } from '../interface/http/routes/health.routes.js';
import { payinsRoutes } from '../interface/http/routes/payins.routes.js';
import { payersRoutes } from '../interface/http/routes/payers.routes.js';
import { sessionRoutes } from '../interface/http/routes/session.routes.js';
import { testHookRoutes } from '../interface/http/routes/test-hooks.routes.js';
import { testSessionRoutes } from '../interface/http/routes/test-sessions.routes.js';
import { webhookRoutes } from '../interface/http/routes/webhooks.routes.js';
import { sessionCookie } from '../interface/http/session-cookie.js';
import { answerUnreadable, answerUnroutable, registerUnknownRoute } from '../interface/http/unroutable.js';
import { alertsIn } from './alerts.js';
import { startBackgroundWork } from './background.js';
import type { AppConfig } from './config.js';
import { buildContainer, type Container } from './container.js';

/** Where JSON log lines go (stdout by default; tests pass a stream to read them). */
export interface LogDestination {
  write(line: string): void;
}

const RECEIVE_TIMEOUT_MS = 10_000;

/** To receive a whole request, not to answer it: a slow Mangopay is not concerned. Then 408 (unroutable.ts). */
const RECEIVE_LIMITS = {
  requestTimeout: RECEIVE_TIMEOUT_MS,
  http: {
    // Node swaps the two limits when the one of the headers is longer, and it is 60 s by default
    headersTimeout: RECEIVE_TIMEOUT_MS,
    connectionsCheckingInterval: 1000, // every 30 s by default
  },
};

/** JSON lines (pino), emails masked, request id in every line of a request; bodies and addresses are never logged. */
const loggerOptions = (destination: LogDestination | undefined) => ({
  redact: LOG_REDACTION,
  serializers: { req: requestLine },
  ...(destination ? { stream: destination } : {}),
});

export function buildApp(cfg: AppConfig, logDestination?: LogDestination): FastifyInstance {
  const headers = answerHeaders(cfg.http);
  const app = Fastify({
    logger: cfg.logging && loggerOptions(logDestination),
    genReqId: req => requestIdFrom(req.headers['x-request-id'], randomUUID),
    requestIdLogLabel: 'requestId',
    // stopping: a request on a connection already open is served like any other (interface/http/graceful-close.ts)
    return503OnClosing: false,
    ...RECEIVE_LIMITS,
    // false: X-Forwarded-For is ignored, anybody can write it
    trustProxy: cfg.http.trustedProxies.length > 0 && [...cfg.http.trustedProxies],
    frameworkErrors: answerUnroutable(headers),
    clientErrorHandler: (error, socket) => {
      const requestId = randomUUID();
      // never the error itself: it holds the bytes received; not writable = already answered, or gone
      if (socket.writable && error.code !== 'ECONNRESET')
        app.log.info({ requestId, reason: error.code }, 'unreadable request refused');
      answerUnreadable(error, socket, { 'X-Request-Id': requestId, ...headers });
    },
    // Reject unknown fields instead of silently dropping them (Fastify's default is removeAdditional: true).
    // `example` is an OpenAPI keyword of the contract, not a validation rule: declared so ajv strict mode accepts it
    // A value of the wrong type is refused, not converted: "2500" is not an amount
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, keywords: ['example'] } },
  });
  const c = buildContainer(cfg, alertsIn(app.log));
  const background = startBackgroundWork(c, cfg, app.log);

  registerForEveryRequest(app, c, cfg, headers);
  registerRoutes(app, c, cfg);

  // the database can be down or not migrated yet: the API starts, and what needs the admins tries again (storage 503)
  app.addHook('onReady', () =>
    c.adminsUpToDate().catch(error => {
      app.log.warn({ reason: failureReason(error) }, 'admins not stored yet, next try when somebody signs in');
    }),
  );
  exposeMetrics(app, c, cfg);
  app.addHook('preClose', async () => background.beginStop());
  app.addHook('onClose', async () => {
    await background.stop();
    await Promise.all([c.publisher.close(), c.storage.close()]);
  });
  return app;
}

/** What every request goes through, in this order. */
function registerForEveryRequest(
  app: FastifyInstance,
  c: Container,
  cfg: AppConfig,
  headers: ReturnType<typeof answerHeaders>,
): void {
  registerCorrelation(app);
  registerRequestMetrics(app, c.metrics); // before the limits: what they refuse is counted too
  registerAnswerHeaders(app, headers);
  registerGracefulClose(app, cfg.shutdownRequestsTimeoutMs);
  registerErrorPresenter(app);
  registerUnknownRoute(app);
  registerAccess(app, c.readSession);
  registerRateLimits(app, { perMinute: cfg.http.limitsPerMinute, clock: systemClock, metrics: c.metrics });
}

/** Before the API answers: a port already taken stops the start. */
function exposeMetrics(app: FastifyInstance, { prometheus }: Container, { metricsPort: port, host }: AppConfig): void {
  if (!prometheus || port === undefined) return;
  let stop: (() => void) | undefined;
  app.addHook('onReady', async () => void (stop = await listenForMetrics(prometheus, { port, host })));
  app.addHook('onClose', async () => stop?.());
}

function registerRoutes(app: FastifyInstance, c: Container, cfg: AppConfig): void {
  healthRoutes(app, {
    providerMode: cfg.provider.mode,
    eventBus: () => c.publisher.kind,
    // with a durable outbox, Kafka down only delays the events
    eventsAccepted: () => (c.storage.pendingEvents ? Promise.resolve(true) : c.publisher.isReady()),
    storageReady: () => c.storage.isReady(),
  });
  const cookie = sessionCookie({ secure: cfg.accounts.secureCookie });
  accountsRoutes(app, { createAccount: c.createAccount, changePassword: c.changePassword });
  sessionRoutes(app, { signIn: c.signIn, signOut: c.signOut, cookie });
  payersRoutes(app, { createPayer: c.createPayer, getPayer: c.getPayer });
  payinsRoutes(app, { createPayin: c.createPayin, getPayin: c.getPayin, listPayins: c.listPayins });
  adminRoutes(app, c);
  webhookRoutes(app, { receive: c.receiveNotification });
  if (!cfg.testHooks) return;
  const { accounts, unitOfWork, pendingEvents } = c.storage;
  testHookRoutes(app, { payers: c.payers, unitOfWork, publisher: c.publisher, pendingEvents });
  if (!cfg.testSessions) return;
  testSessionRoutes(app, { accounts, unitOfWork, openSession: c.openSession, cookie });
}
