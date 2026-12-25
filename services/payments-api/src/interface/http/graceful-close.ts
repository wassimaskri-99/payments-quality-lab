import type { FastifyInstance } from 'fastify';

/**
 * A request running when the API stops is answered, then its connection is closed. Otherwise the client keeps
 * it open (keep-alive, 72 s) and the process is killed before it has closed its database and Kafka connections.
 * The same for a request that ends on an open connection after the stop began (`return503OnClosing: false` in main/app.ts):
 * Fastify would answer a 503 of its own shape. Storage and Kafka are still there: Fastify runs the `onClose` hooks, which
 * close them, only once the server has answered every request.
 * Requests not finished after `timeoutMs` are cut, or a client that never ends its request would hold the stop until the
 * process is killed: Node no longer applies `requestTimeout` once the server is closing.
 */
export function registerGracefulClose(app: FastifyInstance, timeoutMs: number): void {
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    const deadline = setTimeout(() => {
      app.log.warn({ timeoutMs }, 'requests not finished in time, connections cut');
      app.server.closeAllConnections();
    }, timeoutMs);
    app.server.once('close', () => clearTimeout(deadline));
    deadline.unref(); // a server that never listened does not emit 'close'
  });
  app.addHook('onSend', async (_req, reply) => {
    if (closing) reply.header('Connection', 'close');
  });
}
