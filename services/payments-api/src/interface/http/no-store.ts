import type { FastifyInstance } from 'fastify';

/** No answer is kept by a browser or a proxy: they hold personal data, and the next person has another session. */
export const NO_STORE = ['Cache-Control', 'no-store'] as const;

export function registerNoStore(app: FastifyInstance): void {
  app.addHook('onSend', async (_req, reply) => void reply.header(...NO_STORE));
}
