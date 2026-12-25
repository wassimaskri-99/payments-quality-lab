import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApplicationError } from '../../application/application-error.js';
import type { ActiveSession, ReadSession } from '../../application/use-cases/read-session.js';
import { readSessionToken } from './session-cookie.js';

/** Who can use a route: anybody, anybody signed in, or an admin. */
export type Access = 'public' | 'session' | 'admin';

declare module 'fastify' {
  interface FastifyContextConfig {
    access: Access;
  }
  interface FastifyRequest {
    /** Set for the routes that need a session. */
    activeSession: ActiveSession | null;
  }
}

const READS = ['GET', 'HEAD', 'OPTIONS'];
/** `none` = typed in the address bar. Absent = not a browser, or an old one: SameSite=Lax protects it. */
const OUR_PAGES = ['same-origin', 'none'];

const forbidden = (message: string) => new ApplicationError('FORBIDDEN', message);

/**
 * Access is refused by default: a route that does not declare `config.access` prevents the start. Checked before the body
 * is read (docs/adr/0014-accounts-sessions-authorisation.md). Call it before the routes are added.
 */
export function registerAccess(app: FastifyInstance, readSession: Pick<ReadSession, 'execute'>): void {
  app.decorateRequest('activeSession', null);
  app.addHook('onRoute', ({ method, url, config }) => {
    if (!config?.access) throw new Error(`${String(method)} ${url} does not declare its access`);
  });
  app.addHook('onRequest', async (req, reply) => {
    if (req.is404) return;
    refuseOtherSites(req);
    const { access } = req.routeOptions.config;
    if (access === 'public') return;
    req.activeSession = await readSession.execute(readSessionToken(req));
    logAccount(req, reply, req.activeSession.actor.accountId);
    if (access === 'admin' && req.activeSession.actor.role !== 'admin') throw forbidden('For the admins only');
  });
}

/** The session of a request; only in a route whose access is not `public`. */
export function sessionOf({ activeSession }: FastifyRequest): ActiveSession {
  if (!activeSession) throw new Error('This route does not ask for a session');
  return activeSession;
}

/** From now on, every log line of this request carries the account. */
export function logAccount(req: FastifyRequest, reply: FastifyReply, accountId: string): void {
  req.log = reply.log = req.log.child({ accountId });
}

/** A page of another site cannot act with the cookie of its visitor. A GET changes nothing. */
function refuseOtherSites({ method, headers }: FastifyRequest): void {
  const site = headers['sec-fetch-site'];
  if (site === undefined || READS.includes(method)) return;
  if (!OUR_PAGES.includes(String(site))) throw forbidden('Sent by the page of another site');
}
