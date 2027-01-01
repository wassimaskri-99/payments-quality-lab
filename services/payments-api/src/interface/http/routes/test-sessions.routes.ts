import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AccountRepository } from '../../../application/ports/account-repository.js';
import type { UnitOfWork } from '../../../application/ports/unit-of-work.js';
import type { OpenSession } from '../../../application/use-cases/open-session.js';
import { type Account, openAdminAccount, openUserAccount } from '../../../domain/account/account.js';
import { AccountId, LoginEmail } from '../../../domain/account/value-objects.js';
import { PayerId } from '../../../domain/payer/value-objects.js';
import type { SessionCookie } from '../session-cookie.js';

type TestSessionRequest = { readonly role: 'user'; readonly payerId: string } | { readonly role: 'admin' };

export interface TestSessionDeps {
  readonly accounts: Pick<AccountRepository, 'findByEmail'>;
  readonly unitOfWork: UnitOfWork;
  readonly openSession: OpenSession;
  readonly cookie: SessionCookie;
}

/** No password gives it: these accounts are opened by this route only. */
const NO_PASSWORD = `scrypt:16384:8:5:${'A'.repeat(22)}:${'A'.repeat(43)}`;

function testAccount(body: TestSessionRequest): Account {
  const unique = randomBytes(6).toString('hex');
  const common = { id: AccountId.parse(`acc_${unique}`), passwordHash: NO_PASSWORD, createdAt: new Date() };
  if (body.role === 'admin') {
    return openAdminAccount({ ...common, email: LoginEmail.parse(`admin.${unique}@example.com`) });
  }
  const payerId = PayerId.parse(body.payerId);
  return openUserAccount({ ...common, payerId, email: LoginEmail.parse(`${payerId}@example.com`) });
}

/**
 * Registered only when TEST_HOOKS=1 and TEST_SESSIONS=1 (local and CI runs, never a deployed environment): a session without a password, for the payer of the body or for a new admin. That admin is
 * not in ADMIN_ACCOUNTS: the next start of an API on the same database disables it.
 */
export function testSessionRoutes(app: FastifyInstance, deps: TestSessionDeps): void {
  app.post<{ Body: TestSessionRequest }>('/__test/sessions', { config: { access: 'public' } }, async (req, reply) => {
    const wanted = testAccount(req.body);
    const created = await deps.unitOfWork.run(({ accounts }) => accounts.create(wanted));
    const account = created ? wanted : await deps.accounts.findByEmail(wanted.email);
    const opened = account && (await deps.openSession.execute(account));
    if (!opened) throw new Error('No session for this test account');
    deps.cookie.write(reply, opened.token);
    return reply.code(201).send(opened.session);
  });
}
