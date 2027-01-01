import type { FastifyInstance } from 'fastify';
import type { CreatePayin } from '../../../application/use-cases/create-payin.js';
import type { ListPayins } from '../../../application/use-cases/list-payins.js';
import type { GetPayin } from '../../../application/use-cases/get-payin.js';
import type { PayinStatus } from '../../../domain/payin/payin.js';
import { sessionOf } from '../access.js';
import { contextOf } from '../correlation.js';
import { idempotencyKeyOf } from '../idempotency-key.js';
import { type PageParams, pageQueryOf } from '../list-query.js';
import { bodySchema, listQuerySchema } from '../openapi-contract.js';

/** HTTP body of POST /payins (schema CreatePayinRequest of the contract). */
interface CreatePayinRequest {
  readonly payerId: string;
  readonly amount: { readonly value: number; readonly currency: string };
  readonly returnUrl: string;
}

export interface PayinUseCases {
  readonly createPayin: CreatePayin;
  readonly getPayin: GetPayin;
  readonly listPayins: ListPayins;
}

export function payinsRoutes(app: FastifyInstance, useCases: PayinUseCases): void {
  app.get<{ Querystring: PageParams & { readonly status?: PayinStatus } }>(
    '/payins',
    { config: { access: 'session' }, schema: { querystring: listQuerySchema('/payins') } },
    async req =>
      useCases.listPayins.execute({ status: req.query.status, ...pageQueryOf(req.query) }, sessionOf(req).actor),
  );

  app.post<{ Body: CreatePayinRequest }>(
    '/payins',
    { config: { access: 'session', limit: 'creations' }, schema: { body: bodySchema('CreatePayinRequest') } },
    async (req, reply) => {
      const { payin, replayed } = await useCases.createPayin.execute(
        { ...req.body, idempotencyKey: idempotencyKeyOf(req) },
        sessionOf(req).actor,
        contextOf(req),
      );
      return reply.code(201).header('Idempotent-Replayed', String(replayed)).send(payin);
    },
  );

  app.get<{ Params: { id: string } }>('/payins/:id', { config: { access: 'session' } }, async req =>
    useCases.getPayin.execute(req.params.id, sessionOf(req).actor),
  );
}
