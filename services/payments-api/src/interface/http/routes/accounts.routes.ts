import type { FastifyInstance } from 'fastify';
import type { CreateAccount } from '../../../application/use-cases/create-account.js';
import { contextOf } from '../correlation.js';
import { idempotencyKeyOf } from '../idempotency-key.js';
import { bodySchema } from '../openapi-contract.js';

/** HTTP body of POST /accounts (schema CreateAccountRequest of the contract). */
interface CreateAccountRequest {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly password: string;
}

export function accountsRoutes(app: FastifyInstance, useCases: { createAccount: CreateAccount }): void {
  app.post<{ Body: CreateAccountRequest }>(
    '/accounts',
    { config: { access: 'public' }, schema: { body: bodySchema('CreateAccountRequest') } },
    async (req, reply) => {
      const command = { ...req.body, idempotencyKey: idempotencyKeyOf(req) };
      const { payer, replayed } = await useCases.createAccount.execute(command, contextOf(req));
      return reply.code(201).header('Idempotent-Replayed', String(replayed)).send(payer);
    },
  );
}
