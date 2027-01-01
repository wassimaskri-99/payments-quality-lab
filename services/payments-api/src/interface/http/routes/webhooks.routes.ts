import type { FastifyInstance } from 'fastify';
import type { ReceiveProviderNotification } from '../../../application/use-cases/receive-provider-notification.js';
import { contextOf } from '../correlation.js';
import { querySchema } from '../openapi-contract.js';

/** Query string exactly as Mangopay sends it (RessourceId is their spelling, Date = unix seconds). */
interface MangopayHookQuery {
  readonly EventType: string;
  readonly RessourceId: string;
  readonly Date: string;
}

/** 200 = accepted now or before: its event cannot be lost; anything else = not accepted, Mangopay must retry. */
export function webhookRoutes(app: FastifyInstance, useCases: { receive: ReceiveProviderNotification }): void {
  app.get<{ Querystring: MangopayHookQuery }>(
    '/hooks/mangopay',
    { config: { access: 'public', limit: 'webhook' }, schema: { querystring: querySchema('/hooks/mangopay', 'get') } },
    async req => ({
      status: await useCases.receive.execute(
        { eventType: req.query.EventType, resourceId: req.query.RessourceId, unixDate: Number(req.query.Date) },
        contextOf(req),
      ),
    }),
  );
}
