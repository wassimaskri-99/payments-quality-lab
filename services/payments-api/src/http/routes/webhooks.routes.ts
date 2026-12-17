import type { FastifyInstance } from 'fastify';
import { querySchema } from '../../contract.js';
import type { MangopayNotification } from '../../domain/payment-event.js';
import type { WebhookHandler } from '../../events/webhook-handler.js';

/** Mangopay webhook -> Kafka. 200 = accepted (published or already published); 503 = Mangopay must retry. */
export function webhookRoutes(app: FastifyInstance, deps: { webhooks: WebhookHandler }): void {
  app.get<{ Querystring: MangopayNotification }>(
    '/hooks/mangopay',
    { schema: { querystring: querySchema('/hooks/mangopay', 'get') } },
    async req => ({ status: await deps.webhooks.handle(req.query) }),
  );
}
