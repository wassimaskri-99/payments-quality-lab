import { expect, test } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { ChangePassword } from '@payments-api/application/use-cases/change-password';
import { ComparePassword } from '@payments-api/application/use-cases/compare-password';
import { OpenSession } from '@payments-api/application/use-cases/open-session';
import { ReadSession } from '@payments-api/application/use-cases/read-session';
import { SignIn } from '@payments-api/application/use-cases/sign-in';
import { openAdminAccount } from '@payments-api/domain/account/account';
import { AccountId, LoginEmail } from '@payments-api/domain/account/value-objects';
import { aUserAccount } from '@support/suites/account-repository.suite';
import { aPayer } from '@support/suites/payer-repository.suite';
import { FakePasswordHasher, fixedClock, inMemoryStores } from './fakes';

const CURRENT = 'a sentence is easier';
const NEXT = 'another sentence to remember';
const EMAIL = 'ada@example.com';

/** Ada, signed in twice, and an admin, on the real in-memory storage; scrypt is a fake. */
async function setUp() {
  const { accounts, sessions, attempts, unitOfWork } = inMemoryStores();
  const clock = fixedClock('2026-12-25T10:00:00.000Z');
  const hasher = new FakePasswordHasher();
  const adminsUpToDate = () => Promise.resolve();
  let tokens = 0;
  const openSession = new OpenSession({ sessions, clock, newToken: () => `token-${++tokens}`, ttlMs: 60_000 });
  const comparePassword = new ComparePassword({ attempts, hasher, clock });
  const signIn = new SignIn({ accounts, comparePassword, openSession, adminsUpToDate });
  const readSession = new ReadSession({ sessions, clock, adminsUpToDate });
  const changePassword = new ChangePassword({ sessions, unitOfWork, comparePassword, hasher, clock });
  const payer = aPayer();
  const passwordHash = `hashed(${CURRENT})`;
  const root = { id: AccountId.parse('acc_00000000root'), email: LoginEmail.parse('root@example.com') };
  await unitOfWork.run(async stores => {
    await stores.payers.save(payer);
    await stores.accounts.create(aUserAccount(payer.id, { email: LoginEmail.parse(EMAIL), passwordHash }));
    await stores.accounts.create(openAdminAccount({ ...root, passwordHash, createdAt: clock.now() }));
  });
  const login = async (password = CURRENT, email = EMAIL) => (await signIn.execute({ email, password })).token;
  const change = (token: string, currentPassword = CURRENT, newPassword = NEXT) =>
    changePassword.execute({ token, currentPassword, newPassword });
  const isOpen = (token: string) =>
    readSession.execute(token).then(
      () => true,
      () => false,
    );
  return { hasher, attempts, login, change, isOpen };
}

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (e: unknown) => (e instanceof ApplicationError ? e.code : (e as { rule?: string }).rule),
  );

test.describe('ChangePassword use case (unit, fake hasher)', () => {
  test('the new password signs in, the old one does not; the other sessions are closed, this one stays', async () => {
    const { login, change, isOpen } = await setUp();
    const [here, elsewhere] = [await login(), await login()];
    await change(here);
    expect([await isOpen(here), await isOpen(elsewhere)]).toEqual([true, false]);
    expect(await codeOf(login())).toBe('INVALID_CREDENTIALS');
    expect(await isOpen(await login(NEXT))).toBe(true);
  });

  test('a wrong current password: nothing changes, no hash is made, the other sessions go on', async () => {
    const { hasher, login, change, isOpen } = await setUp();
    const [here, elsewhere] = [await login(), await login()];
    expect(await codeOf(change(here, 'not this sentence'))).toBe('INVALID_CREDENTIALS');
    expect(hasher.hashed).toBe(0);
    expect([await isOpen(here), await isOpen(elsewhere)]).toEqual([true, true]);
    expect(await codeOf(login())).toBe('no error');
  });

  test('wrong guesses share the limit of the sign-in: the 11th is refused, even with the right password', async () => {
    const { login, change } = await setUp();
    const here = await login();
    for (let i = 0; i < 10; i++) expect(await codeOf(change(here, 'wrong'))).toBe('INVALID_CREDENTIALS');
    expect(await codeOf(change(here))).toBe('TOO_MANY_ATTEMPTS');
    expect(await codeOf(login())).toBe('TOO_MANY_ATTEMPTS');
  });

  test('a success forgets the attempts', async () => {
    const { login, change } = await setUp();
    const here = await login();
    for (let i = 0; i < 9; i++) await codeOf(change(here, 'wrong'));
    await change(here);
    for (let i = 0; i < 9; i++) await codeOf(change(here, 'wrong'));
    expect(await codeOf(change(here, NEXT, CURRENT))).toBe('no error');
  });

  for (const [what, password] of [
    ['11 characters', 'x'.repeat(11)],
    ['129 characters', 'x'.repeat(129)],
  ] as const) {
    test(`a new password of ${what}: refused before anything is compared`, async () => {
      const { hasher, login, change } = await setUp();
      const here = await login();
      const verified = hasher.verified;
      expect(await codeOf(change(here, CURRENT, password))).toBe('password-length');
      expect(hasher.verified).toBe(verified);
    });
  }

  test('the same letters typed on another keyboard: recognised, and stored in one form', async () => {
    const { login, change } = await setUp();
    const here = await login();
    await change(here, CURRENT, 'cafe\u0301 au lait 1');
    expect(await codeOf(change(here, 'caf\u00e9 au lait 1', NEXT))).toBe('no error');
  });

  test('an admin: FORBIDDEN, nothing is compared', async () => {
    const { hasher, login, change } = await setUp();
    const token = await login(CURRENT, 'root@example.com');
    const verified = hasher.verified;
    expect(await codeOf(change(token))).toBe('FORBIDDEN');
    expect(hasher.verified).toBe(verified);
  });

  test('a session that is over: UNAUTHENTICATED', async () => {
    const { change } = await setUp();
    expect(await codeOf(change('unknown'))).toBe('UNAUTHENTICATED');
  });

  test('two changes at once from two devices: one is done, the other is told that its password is wrong', async () => {
    const { login, change, isOpen } = await setUp();
    const [first, second] = [await login(), await login()];
    const codes = await Promise.all([codeOf(change(first)), codeOf(change(second, CURRENT, `${NEXT}!`))]);
    expect(codes.sort()).toEqual(['INVALID_CREDENTIALS', 'no error']);
    expect([await isOpen(first), await isOpen(second)].filter(Boolean)).toHaveLength(1);
  });

  test('too many passwords being hashed: TOO_MANY_ATTEMPTS, nothing changes', async () => {
    const { hasher, login, change } = await setUp();
    const here = await login();
    hasher.failWith = new ApplicationError('TOO_MANY_ATTEMPTS', 'busy');
    expect(await codeOf(change(here))).toBe('TOO_MANY_ATTEMPTS');
    hasher.failWith = undefined;
    expect(await codeOf(login())).toBe('no error');
  });
});
