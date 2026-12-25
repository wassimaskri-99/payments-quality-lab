import type { FastifyInstance } from 'fastify';
import type { PendingEvents } from '../../../application/ports/outbox.js';
import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import { Email, PayerId, PersonName } from '../../../domain/payer/value-objects.js';
import type { RecordingEventPublisher } from '../../../infrastructure/messaging/publishers.js';

interface SeedPayerRequest {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

// Registered only when TEST_HOOKS=1 (Pact provider states, event assertions). Never in a real deployment.
export function testHookRoutes(
  app: FastifyInstance,
  deps: { payers: PayerRepository; publisher: RecordingEventPublisher; pendingEvents: PendingEvents | undefined },
): void {
  app.post<{ Body: SeedPayerRequest }>('/__test/users', { config: { access: 'public' } }, async (req, reply) => {
    const providerUserId = `user_m_seeded_${req.body.id}`; // one provider user per payer, like Mangopay
    await deps.payers.save({
      id: PayerId.parse(req.body.id),
      firstName: PersonName.parse(req.body.firstName, 'firstName'),
      lastName: PersonName.parse(req.body.lastName, 'lastName'),
      email: Email.parse(req.body.email),
      providerUserId,
      createdAt: new Date(),
    });
    return reply.code(201).send({ ...req.body, providerUserId });
  });

  app.get('/__test/published', { config: { access: 'public' } }, async () => deps.publisher.published);

  app.get(
    '/__test/outbox',
    { config: { access: 'public' } },
    async () => deps.pendingEvents?.backlog() ?? { pending: 0, oldestAgeSeconds: 0 },
  );

  app.delete('/__test/published', { config: { access: 'public' } }, async (_req, reply) => {
    deps.publisher.published.length = 0;
    return reply.code(204).send();
  });

  app.put<{ Body: { down: boolean } }>('/__test/event-bus', { config: { access: 'public' } }, async (req, reply) => {
    deps.publisher.down = req.body.down;
    return reply.code(204).send();
  });
}
