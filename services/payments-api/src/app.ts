import Fastify, { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { MangopayClient, ProviderConfig, ProviderError } from './mangopay.js';
import { IdempotencyStore, KEY_PATTERN, hashBody } from './idempotency.js';

interface User {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  providerUserId: string;
  createdAt: string;
}

const newId = () => 'usr_' + randomBytes(6).toString('hex');

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function buildApp(cfg: ProviderConfig): FastifyInstance {
  const app = Fastify({
    logger: process.env.LOG !== 'off',
    // Reject unknown fields instead of silently dropping them (Fastify default is removeAdditional: true)
    ajv: { customOptions: { removeAdditional: false } },
  });
  const provider = new MangopayClient(cfg);
  const users = new Map<string, User>();
  const idem = new IdempotencyStore<User>();

  // Same rules as contracts/payments-api.yaml (CreateUserRequest)
  const createUserBody = {
    type: 'object',
    additionalProperties: false,
    required: ['firstName', 'lastName', 'email'],
    properties: {
      firstName: { type: 'string', minLength: 1, maxLength: 100 },
      lastName: { type: 'string', minLength: 1, maxLength: 100 },
      email: { type: 'string', format: 'email' },
    },
  } as const;

  app.setErrorHandler((err: any, _req, reply) => {
    if (err.validation) return reply.code(400).send({ code: 'VALIDATION_ERROR', message: err.message });
    if (err instanceof ApiError) return reply.code(err.status).send({ code: err.code, message: err.message });
    if (err instanceof ProviderError) {
      reply.header('Provider-Attempts', String(err.attempts));
      if (err.kind === 'TIMEOUT') return reply.code(504).send({ code: 'PROVIDER_TIMEOUT', message: err.message });
      if (err.kind === 'REJECTED') return reply.code(502).send({ code: 'PROVIDER_REJECTED', message: err.message });
      return reply.code(502).send({ code: 'PROVIDER_UNAVAILABLE', message: err.message });
    }
    app.log.error(err);
    return reply.code(500).send({ code: 'INTERNAL_ERROR', message: 'Unexpected error' });
  });

  app.get('/health', async () => ({ status: 'ok', providerMode: cfg.mode }));

  app.post<{ Body: { firstName: string; lastName: string; email: string } }>(
    '/users',
    { schema: { body: createUserBody } },
    async (req, reply) => {
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
        throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Header Idempotency-Key is required (16-64 chars: letters, digits, - or _)');
      }
      const bodyHash = hashBody(req.body);
      const existing = idem.get(key);
      if (existing) {
        if (existing.bodyHash !== bodyHash) {
          throw new ApiError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different body');
        }
        const replay = await existing.result;
        return reply.code(replay.status).header('Idempotent-Replayed', 'true').send(replay.body);
      }
      const result = await idem.start(key, bodyHash, async () => {
        const mp = await provider.createNaturalUser(req.body, key);
        const user: User = {
          id: newId(),
          firstName: req.body.firstName,
          lastName: req.body.lastName,
          email: req.body.email,
          providerUserId: mp.Id,
          createdAt: new Date().toISOString(),
        };
        users.set(user.id, user);
        return { status: 201, body: user };
      });
      return reply.code(result.status).header('Idempotent-Replayed', 'false').send(result.body);
    },
  );

  // Test hooks: only when TEST_HOOKS=1 (Pact provider states). Never enabled in a real deployment.
  if (process.env.TEST_HOOKS === '1') {
    app.post<{ Body: Omit<User, 'providerUserId' | 'createdAt'> }>('/__test/users', async (req, reply) => {
      const user: User = { ...req.body, providerUserId: 'user_m_seeded', createdAt: new Date().toISOString() };
      users.set(user.id, user);
      return reply.code(201).send(user);
    });
  }

  app.get<{ Params: { id: string } }>('/users/:id', async (req, reply) => {
    const user = users.get(req.params.id);
    if (!user) return reply.code(404).send({ code: 'NOT_FOUND', message: `User ${req.params.id} not found` });
    return user;
  });

  return app;
}
