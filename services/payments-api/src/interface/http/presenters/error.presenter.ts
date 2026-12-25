import type { FastifyInstance } from 'fastify';
import { ApplicationError, type ApplicationErrorCode } from '../../../application/application-error.js';
import { DomainError } from '../../../domain/shared/domain-error.js';

/** The only place that knows which HTTP status goes with which application error. */
const STATUS: Readonly<Record<ApplicationErrorCode, number>> = {
  VALIDATION_ERROR: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  IDEMPOTENCY_KEY_REUSED: 422,
  IDEMPOTENCY_REQUEST_IN_PROGRESS: 409,
  NOT_FOUND: 404,
  PAYER_NOT_FOUND: 422,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  EMAIL_ALREADY_USED: 409,
  TOO_MANY_ATTEMPTS: 429,
  PAYIN_NOT_REFUNDABLE: 409,
  REFUND_EXCEEDS_PAYIN: 422,
  PROVIDER_UNAVAILABLE: 502,
  PROVIDER_REJECTED: 502,
  PROVIDER_TIMEOUT: 504,
  EVENT_BUS_UNAVAILABLE: 503,
  STORAGE_UNAVAILABLE: 503,
};

export interface ErrorBody {
  readonly code: ApplicationErrorCode | 'NOT_READY' | 'INTERNAL_ERROR';
  readonly message: string;
}

/** Every error leaves the API as `{ code, message }` (schema Error of the contract). */
export function registerErrorPresenter(app: FastifyInstance): void {
  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof ApplicationError) {
      const { attempts, retryAfterSeconds } = err.details;
      if (attempts) reply.header('Provider-Attempts', String(attempts));
      if (retryAfterSeconds !== undefined) reply.header('Retry-After', String(retryAfterSeconds));
      // a dependency failed: the cause (SQLSTATE, attempts) goes to the log, never to the client
      if (STATUS[err.code] >= 500) req.log.warn({ code: err.code, details: err.details }, 'request failed');
      return reply.code(STATUS[err.code]).send({ code: err.code, message: err.message } satisfies ErrorBody);
    }
    if (err instanceof DomainError || isValidationError(err) || isUnreadableBody(err)) {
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

/**
 * Fastify could not read the body (invalid or empty JSON, unsupported Content-Type, body too large): the
 * caller's mistake, so 400 like any other invalid input, never 500. Fastify's messages for these are fixed
 * texts that never repeat the body (no personal data in the response or the logs).
 */
const isUnreadableBody = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  'code' in err &&
  typeof (err as { code: unknown }).code === 'string' &&
  ((err as { code: string }).code.startsWith('FST_ERR_CTP_') || isCutBody(err));

/** The client left, or was too slow, before the end of its body: nobody reads the answer, and nothing is broken here. */
const isCutBody = (err: { code?: unknown; statusCode?: unknown }): boolean =>
  err.code === 'ECONNRESET' && err.statusCode === 400;
