import type { FastifyInstance } from 'fastify';

export type AnswerHeaders = Readonly<Record<string, string>>;

const ON_EVERY_ANSWER: AnswerHeaders = {
  // not kept by a browser or a proxy: an answer holds personal data, and the next person has another session
  'Cache-Control': 'no-store',
  // JSON only: opened as a page, an answer loads nothing, runs nothing and is shown in no frame
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
/** One year. Without includeSubDomains: the other hosts of the domain are not ours to decide. */
const HTTPS_ONLY: AnswerHeaders = { 'Strict-Transport-Security': 'max-age=31536000' };

/** The headers of every answer, also of those that no hook sees (unroutable.ts). */
export const answerHeaders = ({ behindHttps }: { readonly behindHttps: boolean }): AnswerHeaders =>
  behindHttps ? { ...ON_EVERY_ANSWER, ...HTTPS_ONLY } : ON_EVERY_ANSWER;

export function registerAnswerHeaders(app: FastifyInstance, headers: AnswerHeaders): void {
  app.addHook('onSend', async (_req, reply) => void reply.headers(headers));
}
