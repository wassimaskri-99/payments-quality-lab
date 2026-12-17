import type { FastifyInstance } from 'fastify';
import { componentSchema } from '../../contract.js';
import type { NewUser } from '../../domain/user.js';
import type { UserService } from '../../users/user-service.js';

export function usersRoutes(app: FastifyInstance, deps: { users: UserService }): void {
  app.post<{ Body: NewUser }>(
    '/users',
    { schema: { body: componentSchema('CreateUserRequest') } },
    async (req, reply) => {
      const key = req.headers['idempotency-key'];
      const { user, replayed } = await deps.users.create(req.body, typeof key === 'string' ? key : undefined);
      return reply.code(201).header('Idempotent-Replayed', String(replayed)).send(user);
    },
  );

  app.get<{ Params: { id: string } }>('/users/:id', async req => deps.users.get(req.params.id));
}
