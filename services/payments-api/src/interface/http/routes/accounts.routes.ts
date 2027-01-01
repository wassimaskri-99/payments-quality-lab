import type { FastifyInstance } from 'fastify';
import type { ChangePassword } from '../../../application/use-cases/change-password.js';
import type { CreateAccount } from '../../../application/use-cases/create-account.js';
import { contextOf } from '../correlation.js';
import { idempotencyKeyOf } from '../idempotency-key.js';
import { bodySchema } from '../openapi-contract.js';
import { readSessionToken } from '../session-cookie.js';

/** HTTP body of POST /accounts (schema CreateAccountRequest of the contract). */
interface CreateAccountRequest {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly password: string;
}

/** HTTP body of PUT /account/password (schema ChangePasswordRequest of the contract). */
interface ChangePasswordRequest {
  readonly currentPassword: string;
  readonly newPassword: string;
}

export function accountsRoutes(
  app: FastifyInstance,
  useCases: { createAccount: CreateAccount; changePassword: ChangePassword },
): void {
  app.post<{ Body: CreateAccountRequest }>(
    '/accounts',
    { config: { access: 'public', limit: 'passwords' }, schema: { body: bodySchema('CreateAccountRequest') } },
    async (req, reply) => {
      const command = { ...req.body, idempotencyKey: idempotencyKeyOf(req) };
      const { payer, replayed } = await useCases.createAccount.execute(command, contextOf(req));
      return reply.code(201).header('Idempotent-Replayed', String(replayed)).send(payer);
    },
  );

  app.put<{ Body: ChangePasswordRequest }>(
    '/account/password',
    { config: { access: 'session', limit: 'passwords' }, schema: { body: bodySchema('ChangePasswordRequest') } },
    async (req, reply) => {
      await useCases.changePassword.execute({ ...req.body, token: readSessionToken(req) ?? '' });
      return reply.code(204).send();
    },
  );
}
