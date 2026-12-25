import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { ComparePassword } from '@payments-api/application/use-cases/compare-password';
import { OpenSession } from '@payments-api/application/use-cases/open-session';
import { ReadSession } from '@payments-api/application/use-cases/read-session';
import { SignIn } from '@payments-api/application/use-cases/sign-in';
import { SignOut } from '@payments-api/application/use-cases/sign-out';
import { SyncAdmins } from '@payments-api/application/use-cases/sync-admins';
import type { Account } from '@payments-api/domain/account/account';
import { LoginEmail } from '@payments-api/domain/account/value-objects';
import { aUserAccount } from '@support/suites/account-repository.suite';
import { aPayer } from '@support/suites/payer-repository.suite';
import { FakePasswordHasher, inMemoryStores, sequentialIds } from './fakes';

const PASSWORD = 'a sentence is easier';
const MINUTE = 60_000;
const START = Date.parse('2026-12-25T10:00:00.000Z');

/** Everything about sessions on the real in-memory storage, with one user, Ada; scrypt is a fake. */
async function setUp() {
  let ms = START;
  const clock = { now: () => new Date(ms) };
  const stores = inMemoryStores();
  const { accounts, sessions, attempts, unitOfWork } = stores;
  const hasher = new FakePasswordHasher();
  const prepared = { calls: 0, failWith: undefined as Error | undefined };
  const adminsUpToDate = async () => {
    prepared.calls++;
    if (prepared.failWith) throw prepared.failWith;
  };
  let tokens = 0;
  const newToken = () => `token-${++tokens}`;
  const openSession = new OpenSession({ sessions, clock, newToken, ttlMs: 480 * MINUTE });
  const comparePassword = new ComparePassword({ attempts, hasher, clock });
  const signIn = new SignIn({ accounts, comparePassword, openSession, adminsUpToDate });
  const readSession = new ReadSession({ sessions, clock, adminsUpToDate });
  const signOut = new SignOut(sessions);
  const syncAdmins = new SyncAdmins({ unitOfWork, clock, ids: sequentialIds() });
  const payer = aPayer();
  const ada = aUserAccount(payer.id, {
    email: LoginEmail.parse('ada@example.com'),
    passwordHash: `hashed(${PASSWORD})`,
  });
  await unitOfWork.run(async stored => {
    await stored.payers.save(payer);
    await stored.accounts.create(ada);
  });
  const login = (password = PASSWORD, email = 'ada@example.com') => signIn.execute({ email, password });
  const advance = (by: number) => void (ms += by);
  return { ...stores, ada, payer, hasher, prepared, login, readSession, signOut, syncAdmins, openSession, advance };
}

const failureOf = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (e: unknown) => (e instanceof ApplicationError ? { code: e.code, message: e.message, details: e.details } : e),
  );
const REFUSED = { code: 'INVALID_CREDENTIALS', message: 'Wrong e-mail or password', details: {} };
const NO_SESSION = { code: 'UNAUTHENTICATED', message: 'Sign in first', details: {} };

test.describe('SignIn use case (unit, fake hasher)', () => {
  test('gives a new token each time, and the session it opens', async () => {
    const { ada, payer, login, readSession } = await setUp();
    const { token, session } = await login();
    expect(session).toEqual({
      accountId: ada.id,
      role: 'user',
      email: 'ada@example.com',
      payerId: payer.id,
      expiresAt: '2026-12-25T18:00:00.000Z',
    });
    expect((await login()).token).not.toBe(token);
    expect(await readSession.execute(token)).toEqual({
      actor: { accountId: ada.id, role: 'user', payerId: payer.id },
      session,
    });
  });

  test('the e-mail in another case, the password typed on another keyboard: signed in', async () => {
    const { login, accounts, unitOfWork } = await setUp();
    expect((await login(PASSWORD, 'ADA@Example.com')).session.email).toBe('ada@example.com');
    const payer = aPayer();
    const email = LoginEmail.parse('zoe@example.com');
    await unitOfWork.run(async stored => {
      await stored.payers.save(payer);
      await stored.accounts.create(aUserAccount(payer.id, { email, passwordHash: 'hashed(caf\u00e9 au lait 1)' }));
    });
    expect(await accounts.findByEmail(email)).toBeDefined();
    expect((await login('cafe\u0301 au lait 1', email)).session.email).toBe(email);
  });

  test('unknown e-mail, not an e-mail, wrong password, disabled admin: the same answer after one scrypt each', async () => {
    const { hasher, login, syncAdmins } = await setUp();
    const email = LoginEmail.parse('root@example.com');
    await syncAdmins.execute([{ email, passwordHash: `hashed(${PASSWORD})` }]);
    await syncAdmins.execute([]);
    for (const attempt of [
      () => login(PASSWORD, 'nobody@example.com'),
      () => login(PASSWORD, 'not an e-mail'),
      () => login('wrong'),
      () => login(PASSWORD, 'root@example.com'),
    ]) {
      const before = hasher.verified;
      expect(await failureOf(attempt())).toEqual(REFUSED);
      expect(hasher.verified - before).toBe(1);
    }
  });

  for (const [who, email] of [
    ['a known e-mail', 'ada@example.com'],
    ['an unknown e-mail', 'nobody@example.com'],
  ] as const) {
    test(`${who}: 10 wrong passwords, then 429 even with the right one, and nothing is hashed any more`, async () => {
      const { hasher, login, advance } = await setUp();
      for (let i = 0; i < 10; i++) expect(await failureOf(login('wrong', email))).toEqual(REFUSED);
      advance(5 * MINUTE + 1);
      expect(await failureOf(login(PASSWORD, email.toUpperCase()))).toEqual({
        code: 'TOO_MANY_ATTEMPTS',
        message: 'Too many attempts for this e-mail, try again later',
        details: { retryAfterSeconds: 600 }, // rounded up: 599.999 s are left
      });
      expect(hasher.verified).toBe(10);
      advance(10 * MINUTE - 2);
      expect(await failureOf(login('wrong', email))).toMatchObject({ details: { retryAfterSeconds: 1 } });
      advance(1);
      expect(await failureOf(login('wrong', email))).toEqual(REFUSED);
    });
  }

  test('20 simultaneous wrong passwords: 10 are compared, 10 are refused', async () => {
    const { hasher, login } = await setUp();
    const answers = await Promise.all(Array.from({ length: 20 }, () => failureOf(login('wrong'))));
    expect(answers.filter(a => (a as { code: string }).code === 'TOO_MANY_ATTEMPTS')).toHaveLength(10);
    expect(hasher.verified).toBe(10);
  });

  test('a success forgets the attempts of this e-mail', async () => {
    const { login } = await setUp();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 9; i++) expect(await failureOf(login('wrong'))).toEqual(REFUSED);
      expect((await login()).session.role).toBe('user');
    }
  });

  test('the queue of scrypt is full: TOO_MANY_ATTEMPTS, no session, and nothing is counted', async () => {
    const { hasher, login, attempts } = await setUp();
    const counted: string[] = [];
    const count = attempts.count.bind(attempts);
    attempts.count = (emailHash, ...rest) => {
      counted.push(emailHash);
      return count(emailHash, ...rest);
    };
    const busy = { code: 'TOO_MANY_ATTEMPTS', message: 'busy', details: { retryAfterSeconds: 2 } };
    hasher.failWith = new ApplicationError('TOO_MANY_ATTEMPTS', busy.message, busy.details);
    for (let i = 0; i < 12; i++) expect(await failureOf(login())).toEqual(busy);
    expect(counted).toEqual([]);
    hasher.failWith = undefined;
    expect((await login()).session.role).toBe('user');
    expect(counted).toHaveLength(1);
  });

  test('the storage fails while the account is read: told as such, not as a wrong password', async () => {
    const { accounts, login } = await setUp();
    accounts.findByEmail = () => Promise.reject(new ApplicationError('STORAGE_UNAVAILABLE', 'down'));
    expect(await failureOf(login())).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
  });

  test('the account is disabled or gets another password while the password is compared: refused', async () => {
    const { login, hasher, syncAdmins } = await setUp();
    const email = LoginEmail.parse('root@example.com');
    const root = { email, passwordHash: `hashed(${PASSWORD})` };
    for (const listed of [[], [{ email, passwordHash: 'hashed(another sentence)' }]]) {
      await syncAdmins.execute([root]);
      hasher.onVerify = async () => void (await syncAdmins.execute(listed));
      expect(await failureOf(login(PASSWORD, email))).toEqual(REFUSED);
      hasher.onVerify = undefined;
    }
  });
});

test.describe('ReadSession / SignOut use cases (unit)', () => {
  test('no token, an invented one, or the hash kept in the storage: UNAUTHENTICATED', async () => {
    const { login, readSession } = await setUp();
    const { token } = await login();
    const stored = createHash('sha256').update(token).digest('hex');
    for (const wrong of [undefined, '', 'invented', stored]) {
      expect(await failureOf(readSession.execute(wrong))).toEqual(NO_SESSION);
    }
  });

  test('a session ends after its fixed life, used or not', async () => {
    const { login, readSession, advance } = await setUp();
    const { token } = await login();
    advance(480 * MINUTE - 1);
    expect((await readSession.execute(token)).actor.role).toBe('user');
    advance(1);
    expect(await failureOf(readSession.execute(token))).toEqual(NO_SESSION);
  });

  test('signing out ends this session, not the other ones of the account; signing out twice is fine', async () => {
    const { login, readSession, signOut } = await setUp();
    const [first, second] = [await login(), await login()];
    for (const token of [first.token, first.token, undefined, 'invented']) await signOut.execute(token);
    expect(await failureOf(readSession.execute(first.token))).toEqual(NO_SESSION);
    expect((await readSession.execute(second.token)).session).toEqual(second.session);
  });

  test('as long as the admins of the environment are not stored, nobody signs in nor uses a session', async () => {
    const { login, readSession, prepared } = await setUp();
    const { token } = await login();
    prepared.failWith = new ApplicationError('STORAGE_UNAVAILABLE', 'down');
    expect(await failureOf(login())).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(await failureOf(readSession.execute(token))).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    prepared.failWith = undefined;
    expect((await readSession.execute(token)).actor.role).toBe('user');
  });
});

test.describe('SyncAdmins use case (unit)', () => {
  const root = { email: LoginEmail.parse('root@example.com'), passwordHash: `hashed(${PASSWORD})` };
  const second = { email: LoginEmail.parse('second@example.com'), passwordHash: `hashed(${PASSWORD})` };

  test('creates the listed admins; they sign in without a payer', async () => {
    const { syncAdmins, login, readSession } = await setUp();
    expect(await syncAdmins.execute([root, second])).toEqual({ active: 2, refused: [] });
    const { token, session } = await login(PASSWORD, root.email);
    expect(session).toEqual({
      accountId: 'acc_000000000001',
      role: 'admin',
      email: root.email,
      expiresAt: '2026-12-25T18:00:00.000Z',
    });
    expect((await readSession.execute(token)).actor).toEqual({ accountId: session.accountId, role: 'admin' });
  });

  test('the same list again changes nothing: the sessions go on', async () => {
    const { syncAdmins, login, readSession } = await setUp();
    await syncAdmins.execute([root]);
    const { token } = await login(PASSWORD, root.email);
    expect(await syncAdmins.execute([root])).toEqual({ active: 1, refused: [] });
    expect((await readSession.execute(token)).actor.role).toBe('admin');
  });

  test('an admin no longer listed: sessions dead, also once listed again', async () => {
    const { syncAdmins, login, readSession } = await setUp();
    await syncAdmins.execute([root, second]);
    const [gone, stays] = [await login(PASSWORD, root.email), await login(PASSWORD, second.email)];
    expect(await syncAdmins.execute([second])).toEqual({ active: 1, refused: [] });
    expect(await failureOf(readSession.execute(gone.token))).toEqual(NO_SESSION);
    expect((await readSession.execute(stays.token)).actor.role).toBe('admin');
    await syncAdmins.execute([root, second]);
    expect(await failureOf(readSession.execute(gone.token))).toEqual(NO_SESSION);
    expect((await login(PASSWORD, root.email)).session.accountId).toBe(gone.session.accountId);
  });

  test('another hash: the sessions are dead, only the new password works', async () => {
    const { syncAdmins, login, readSession } = await setUp();
    await syncAdmins.execute([root]);
    const { token } = await login(PASSWORD, root.email);
    await syncAdmins.execute([{ ...root, passwordHash: 'hashed(another sentence)' }]);
    expect(await failureOf(readSession.execute(token))).toEqual(NO_SESSION);
    expect(await failureOf(login(PASSWORD, root.email))).toEqual(REFUSED);
    expect((await login('another sentence', root.email)).session.role).toBe('admin');
  });

  test('the e-mail of a user: it stays a user with its password, and it is told by its id', async () => {
    const { syncAdmins, login, ada, accounts } = await setUp();
    const listed = { email: ada.email, passwordHash: 'hashed(another sentence)' };
    expect(await syncAdmins.execute([listed, root])).toEqual({ active: 1, refused: [ada.id] });
    expect((await login()).session.role).toBe('user');
    expect(await accounts.findByEmail(ada.email)).toEqual(ada satisfies Account);
  });

  test('no admin listed: none, never a default one', async () => {
    const { syncAdmins } = await setUp();
    expect(await syncAdmins.execute([])).toEqual({ active: 0, refused: [] });
  });
});
