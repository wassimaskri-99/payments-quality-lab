import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { setImmediate } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';

/** Connections accepted at most once the stop has begun: one turn of the event loop each. */
const MAX_LATE_CONNECTIONS = 1000;

/**
 * A request running when the API stops is answered, then its connection is closed. Otherwise the client keeps
 * it open (keep-alive, 72 s) and the process is killed before it has closed its database and Kafka connections.
 * The same for a request that ends on an open connection after the stop began (`return503OnClosing: false` in main/app.ts):
 * Fastify would answer a 503 of its own shape. Storage and Kafka are still there: Fastify runs the `onClose` hooks, which
 * close them, only once the server has answered every request.
 * Requests not finished after `timeoutMs` are cut, or a client that never ends its request would hold the stop until the
 * process is killed: Node no longer applies `requestTimeout` once the server is closing. Connections that have sent nothing
 * (browsers open some in advance) are closed at once.
 */
export function registerGracefulClose(app: FastifyInstance, timeoutMs: number): void {
  let closing = false;
  const connections = trackConnections(app.server);
  app.addHook('preClose', async () => {
    closing = true;
    await connections.readArrived();
    connections.closeSilent();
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

function trackConnections(server: Server) {
  const sockets = new Set<Socket>();
  let accepted = 0;
  server.on('connection', socket => {
    accepted++;
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return {
    /**
     * Waits until the requests already sent are read. Node accepts one connection at each turn of the event loop and reads it at
     * the next one: two turns without a new connection, and nothing is left.
     */
    readArrived: async (): Promise<void> => {
      for (let turn = 0, before = -1; before < accepted && turn < MAX_LATE_CONNECTIONS; turn++) {
        before = accepted;
        await setImmediate();
        await setImmediate();
      }
    },
    /** Closes the connections without a single byte received: no request waits on them. */
    closeSilent: (): void => {
      for (const socket of sockets) if (socket.bytesRead === 0) socket.destroy();
    },
  };
}
