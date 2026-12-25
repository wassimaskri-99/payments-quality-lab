import type { FastifyInstance } from 'fastify';
import { toPayinView } from '../../../application/dto/payin.mapper.js';
import type { PendingEvents } from '../../../application/ports/outbox.js';
import type { PayerRepository } from '../../../application/ports/payer-repository.js';
import type { UnitOfWork } from '../../../application/ports/unit-of-work.js';
import { settlePayin, startPayin } from '../../../domain/payin/payin.js';
import { Money, PayinId } from '../../../domain/payin/value-objects.js';
import { Email, PayerId, PersonName } from '../../../domain/payer/value-objects.js';
import type { RecordingEventPublisher } from '../../../infrastructure/messaging/publishers.js';
import { contextOf } from '../correlation.js';

interface SeedPayerRequest {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

interface SeedPayinRequest {
  readonly id: string;
  readonly payerId: string;
  readonly amount: { readonly value: number; readonly currency: string };
}

interface SeedDeps {
  readonly payers: PayerRepository;
  readonly unitOfWork: UnitOfWork;
}

export interface TestHookDeps extends SeedDeps {
  readonly publisher: RecordingEventPublisher;
  readonly pendingEvents: PendingEvents | undefined;
}

/** Payers and pay-ins whose ids are chosen (Pact provider states). */
function seedRoutes(app: FastifyInstance, deps: SeedDeps): void {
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

  /** A pay-in whose id is chosen, paid already. Again with the same id: nothing more. */
  app.post<{ Body: SeedPayinRequest }>('/__test/payins', { config: { access: 'public' } }, async (req, reply) => {
    const { id, payerId, amount } = req.body;
    const started = startPayin({
      id: PayinId.parse(id),
      payerId: PayerId.parse(payerId),
      providerPayinId: `payin_m_seeded_${id}`,
      amount: Money.create(amount.value, amount.currency),
      returnUrl: 'http://localhost:5173/paiements/retour',
      redirectUrl: `http://127.0.0.1/secure-mode/${id}`,
      createdAt: new Date(),
    });
    const paid = settlePayin(started, { status: 'SUCCEEDED' }, started.createdAt);
    const context = contextOf(req);
    await deps.unitOfWork.run(async ({ payins }) => {
      await payins.create(started, context);
      await payins.changeStatus(paid, 'CREATED', context);
    });
    return reply.code(201).send(toPayinView(paid));
  });
}

// Registered only when TEST_HOOKS=1 (Pact provider states, event assertions). Never in a real deployment.
export function testHookRoutes(app: FastifyInstance, deps: TestHookDeps): void {
  seedRoutes(app, deps);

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
