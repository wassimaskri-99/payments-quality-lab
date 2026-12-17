import type { FastifyInstance } from 'fastify';
import { ApplicationError, type ApplicationErrorCode } from '../../../application/application-error.js';
import { DomainError } from '../../../domain/shared/domain-error.js';

/** The only place that knows which HTTP status goes with which application error. */
const STATUS: Readonly<Record<ApplicationErrorCode, number>> = {
  VALIDATION_ERROR: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  IDEMPOTENCY_KEY_REUSED: 422,
  NOT_FOUND: 404,
  PAYER_NOT_FOUND: 422,
  PROVIDER_UNAVAILABLE: 502,
  PROVIDER_REJECTED: 502,
  PROVIDER_TIMEOUT: 504,
  EVENT_BUS_UNAVAILABLE: 503,
};

export interface ErrorBody {
  readonly code: ApplicationErrorCode | 'NOT_READY' | 'INTERNAL_ERROR';
  readonly message: string;
}

/** Every error leaves the API as `{ code, message }` (schema Error of the contract). */
export function registerErrorPresenter(app: FastifyInstance): void {
  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof ApplicationError) {
      if (err.details['attempts'] !== undefined) reply.header('Provider-Attempts', String(err.details['attempts']));
      return reply.code(STATUS[err.code]).send({ code: err.code, message: err.message } satisfies ErrorBody);
    }
    if (err instanceof DomainError || isValidationError(err)) {
      return reply.code(400).send({ code: 'VALIDATION_ERROR', message: (err as Error).message } satisfies ErrorBody);
    }
    req.log.error({ err }, 'unexpected error');
    return reply.code(500).send({ code: 'INTERNAL_ERROR', message: 'Unexpected error' } satisfies ErrorBody);
  });
}

const isValidationError = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  'validation' in err &&
  Boolean((err as { validation: unknown }).validation);
