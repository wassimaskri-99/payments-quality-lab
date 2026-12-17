import type { FastifyInstance } from 'fastify';
import type { User } from '../../domain/user.js';
import type { RecordingPublisher } from '../../events/event-publisher.js';
import type { UserService } from '../../users/user-service.js';

// Registered only when TEST_HOOKS=1 (Pact provider states, event assertions). Never in a real deployment.
export function testHookRoutes(
  app: FastifyInstance,
  deps: { users: UserService; publisher: RecordingPublisher },
): void {
  app.post<{ Body: Pick<User, 'id' | 'firstName' | 'lastName' | 'email'> }>('/__test/users', async (req, reply) => {
    const user: User = { ...req.body, providerUserId: 'user_m_seeded', createdAt: new Date().toISOString() };
    deps.users.seed(user);
    return reply.code(201).send(user);
  });

  app.get('/__test/published', async () =>
    deps.publisher.published.map(e => ({ key: e.key, topic: e.topic, value: e.value })),
  );

  app.delete('/__test/published', async (_req, reply) => {
    deps.publisher.published.length = 0;
    return reply.code(204).send();
  });

  app.put<{ Body: { down: boolean } }>('/__test/event-bus', async (req, reply) => {
    deps.publisher.down = req.body.down;
    return reply.code(204).send();
  });
}
