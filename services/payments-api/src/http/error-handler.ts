import type { FastifyError, FastifyInstance } from 'fastify';
import { ApiError } from '../errors.js';

/** Every error leaves the API as `{ code, message }` (schema Error of the contract). */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | ApiError | Error, req, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.status).headers(err.headers).send({ code: err.code, message: err.message });
    }
    if ('validation' in err && err.validation) {
      return reply.code(400).send({ code: 'VALIDATION_ERROR', message: err.message });
    }
    req.log.error({ err }, 'unexpected error');
    return reply.code(500).send({ code: 'INTERNAL_ERROR', message: 'Unexpected error' });
  });
}
