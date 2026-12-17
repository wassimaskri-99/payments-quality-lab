import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RequestContext } from '../../application/dto/request-context.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The X-Request-Id of a request: the client's when it is exactly one UUID, otherwise a new one.
 * Never trusted blindly: the id is written in every log line (a raw value could inject fake lines).
 */
export function requestIdFrom(header: string | readonly string[] | undefined, newId: () => string): string {
  return typeof header === 'string' && UUID.test(header) ? header : newId();
}

/** Every response, errors and unknown routes included, carries the id of its request. */
export function registerCorrelation(app: FastifyInstance): void {
  app.addHook('onSend', (req, reply, payload, done) => {
    reply.header('X-Request-Id', req.id);
    done(null, payload);
  });
}

/** The request context handed to use cases. */
export const contextOf = (req: FastifyRequest): RequestContext => ({ requestId: req.id });
