import type { FastifyInstance } from 'fastify';
import type { SignIn } from '../../../application/use-cases/sign-in.js';
import type { SignOut } from '../../../application/use-cases/sign-out.js';
import { logAccount, sessionOf } from '../access.js';
import { bodySchema } from '../openapi-contract.js';
import { readSessionToken, type SessionCookie } from '../session-cookie.js';

/** HTTP body of POST /session (schema CreateSessionRequest of the contract). */
interface CreateSessionRequest {
  readonly email: string;
  readonly password: string;
}

export function sessionRoutes(
  app: FastifyInstance,
  { signIn, signOut, cookie }: { signIn: SignIn; signOut: SignOut; cookie: SessionCookie },
): void {
  app.post<{ Body: CreateSessionRequest }>(
    '/session',
    { config: { access: 'public', limit: 'passwords' }, schema: { body: bodySchema('CreateSessionRequest') } },
    async (req, reply) => {
      const { token, session } = await signIn.execute(req.body);
      logAccount(req, reply, session.accountId);
      cookie.write(reply, token);
      return session;
    },
  );

  app.get('/session', { config: { access: 'session' } }, async req => sessionOf(req).session);

  app.delete('/session', { config: { access: 'public' } }, async (req, reply) => {
    await signOut.execute(readSessionToken(req));
    cookie.remove(reply);
    return reply.code(204).send();
  });
}
