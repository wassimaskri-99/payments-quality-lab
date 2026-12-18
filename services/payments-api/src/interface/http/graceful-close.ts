import type { FastifyInstance } from 'fastify';

/**
 * A request running when the API stops is answered, then its connection is closed. Otherwise the client keeps
 * it open (keep-alive, 72 s) and the process is killed before it has closed its database and Kafka connections.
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
