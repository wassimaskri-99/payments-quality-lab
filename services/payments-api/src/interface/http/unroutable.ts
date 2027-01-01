import { STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AnswerHeaders } from './answer-headers.js';
import type { ErrorBody } from './presenters/error.presenter.js';

// Requests that reach no route. Fastify answers them with a shape of its own that repeats the address, query string
// included: it can hold personal data. Here: { code, message } and X-Request-Id like every answer, the address never.

const UNKNOWN: ErrorBody = { code: 'NOT_FOUND', message: 'No such address or method' };
const UNDECODABLE: ErrorBody = { code: 'VALIDATION_ERROR', message: 'The address cannot be decoded' };
const NOT_HTTP: ErrorBody = {
  code: 'VALIDATION_ERROR',
  message: 'The request is not valid HTTP, too long or too slow',
};

/** Unknown route, or method that a route does not serve. */
export function registerUnknownRoute(app: FastifyInstance): void {
  app.setNotFoundHandler((_req, reply) => reply.code(404).send(UNKNOWN));
}

/**
 * Fastify option `frameworkErrors`: the router gave up before any hook, so the id and the headers are added here. A parameter that is too
 * long is an id nobody has. The connection is always closed: graceful-close.ts cannot do it here while the API stops.
 */
export const answerUnroutable =
  (headers: AnswerHeaders) =>
  (error: FastifyError, req: FastifyRequest, reply: FastifyReply): void => {
    const [status, body] = error.code === 'FST_ERR_MAX_PARAM_LENGTH' ? [404, UNKNOWN] : [400, UNDECODABLE];
    void reply
      .code(status)
      .headers({ ...headers, 'X-Request-Id': req.id, Connection: 'close' })
      .send(body);
  };

const STATUS_OF_SOCKET_ERROR: Readonly<Record<string, number>> = {
  ERR_HTTP_REQUEST_TIMEOUT: 408,
  HPE_HEADER_OVERFLOW: 431,
};

/** Fastify option `clientErrorHandler`: Node could not read the request, there is only a socket to write to. */
export function answerUnreadable(error: NodeJS.ErrnoException, socket: Socket, headers: AnswerHeaders): void {
  if (error.code === 'ECONNRESET' || !socket.writable) return void socket.destroy();
  const status = STATUS_OF_SOCKET_ERROR[error.code ?? ''] ?? 400;
  const body = JSON.stringify(NOT_HTTP);
  const head = [
    `HTTP/1.1 ${status} ${STATUS_CODES[status]}`,
    ...Object.entries(headers).map(header => header.join(': ')),
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
  ];
  socket.write(`${head.join('\r\n')}\r\n\r\n${body}`);
  socket.destroySoon(); // once written, without waiting for the client to close its side
}
