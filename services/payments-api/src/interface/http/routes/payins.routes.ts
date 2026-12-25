import type { FastifyInstance } from 'fastify';
import type { CreatePayin } from '../../../application/use-cases/create-payin.js';
import type { GetPayin } from '../../../application/use-cases/get-payin.js';
import { sessionOf } from '../access.js';
import { contextOf } from '../correlation.js';
import { idempotencyKeyOf } from '../idempotency-key.js';
import { bodySchema } from '../openapi-contract.js';

/** HTTP body of POST /payins (schema CreatePayinRequest of the contract). */
interface CreatePayinRequest {
  readonly payerId: string;
  readonly amount: { readonly value: number; readonly currency: string };
  readonly returnUrl: string;
}

export function payinsRoutes(app: FastifyInstance, useCases: { createPayin: CreatePayin; getPayin: GetPayin }): void {
  app.post<{ Body: CreatePayinRequest }>(
    '/payins',
    { config: { access: 'session' }, schema: { body: bodySchema('CreatePayinRequest') } },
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
