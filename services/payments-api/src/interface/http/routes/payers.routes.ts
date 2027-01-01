import type { FastifyInstance } from 'fastify';
import type { CreatePayer } from '../../../application/use-cases/create-payer.js';
import type { GetPayer } from '../../../application/use-cases/get-payer.js';
import { sessionOf } from '../access.js';
import { contextOf } from '../correlation.js';
import { idempotencyKeyOf } from '../idempotency-key.js';
import { bodySchema } from '../openapi-contract.js';

/** HTTP body of POST /users (schema CreateUserRequest of the contract). */
interface CreateUserRequest {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

export function payersRoutes(app: FastifyInstance, useCases: { createPayer: CreatePayer; getPayer: GetPayer }): void {
  app.post<{ Body: CreateUserRequest }>(
    '/users',
    { config: { access: 'public', limit: 'creations' }, schema: { body: bodySchema('CreateUserRequest') } },
    async (req, reply) => {
      const { payer, replayed } = await useCases.createPayer.execute(
        { ...req.body, idempotencyKey: idempotencyKeyOf(req) },
        contextOf(req),
      );
      return reply.code(201).header('Idempotent-Replayed', String(replayed)).send(payer);
    },
  );

  app.get<{ Params: { id: string } }>('/users/:id', { config: { access: 'session' } }, async req =>
    useCases.getPayer.execute(req.params.id, sessionOf(req).actor),
  );
}
