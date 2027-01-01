import type { FastifyRequest } from 'fastify';

/** Header Idempotency-Key; its format is checked by the use case. */
export const idempotencyKeyOf = (req: FastifyRequest): string | undefined => {
  const key = req.headers['idempotency-key'];
  return typeof key === 'string' ? key : undefined;
};
