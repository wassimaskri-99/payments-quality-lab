import type { FastifyInstance } from 'fastify';

/**
 * A request running when the API stops is answered, then its connection is closed. Otherwise the client keeps
 * it open (keep-alive, 72 s) and the process is killed before it has closed its database and Kafka connections.
 * The same for a request that ends on an open connection after the stop began (`return503OnClosing: false` in main/app.ts):
 * Fastify would answer a 503 of its own shape. Storage and Kafka are still there: Fastify runs the `onClose` hooks, which
 * close them, only once the server has answered every request.
 */
export function registerGracefulClose(app: FastifyInstance): void {
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
  });
  app.addHook('onSend', async (_req, reply) => {
    if (closing) reply.header('Connection', 'close');
  });
}
