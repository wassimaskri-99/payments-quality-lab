import { expect, test } from '@playwright/test';
import { ApplicationError } from '@payments-api/application/application-error';
import { ComparePassword } from '@payments-api/application/use-cases/compare-password';
import { CreateAccount } from '@payments-api/application/use-cases/create-account';
import { LoginEmail } from '@payments-api/domain/account/value-objects';
import { registerPayer } from '@payments-api/domain/payer/payer';
import { payerResponseCodec } from '@payments-api/infrastructure/idempotency/payer-response.codec';
import { type DomainError } from '@payments-api/domain/shared/domain-error';
import { aPayer } from '@support/suites/payer-repository.suite';
import {
  context,
  failure,
  FakePasswordHasher,
  FakeProvider,
  fixedClock,
  inMemoryIdempotency,
  inMemoryStores,
  interruptedIdempotencyFor,
  sequentialIds,
} from './fakes';

const KEY = '6f1c2a54-0d7e-4c1b-9b8e-1f2a3b4c5d6e';
const PASSWORD = 'a sentence is easier';
const input = { firstName: 'Ada', lastName: 'Lovelace', email: 'Ada@Example.com', password: PASSWORD };
const command = { ...input, idempotencyKey: KEY as string | undefined };

/** The use case on the real in-memory storage; Mangopay and scrypt are fakes. */
function setUp(adminsStored = true, idempotency = inMemoryIdempotency()) {
  const provider = new FakeProvider();
  const hasher = new FakePasswordHasher();
  const { payers, accounts, attempts, unitOfWork } = inMemoryStores();
  const createAccount = new CreateAccount({
    provider,
    hasher,
    comparePassword: new ComparePassword({ attempts, hasher, clock: fixedClock() }),
    accounts,
    unitOfWork,
    idempotency,
    clock: fixedClock(),
    ids: sequentialIds(),
    adminsUpToDate: () => (adminsStored ? Promise.resolve() : Promise.reject(new Error('admins not stored'))),
  });
  const signUp = (changes: Partial<typeof command> = {}) =>
    createAccount.execute({ ...command, ...changes }, context());
  const accountOf = (email: string) => accounts.findByEmail(LoginEmail.parse(email));
  return { provider, hasher, payers, unitOfWork, signUp, accountOf };
}

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (e: unknown) => (e instanceof ApplicationError ? e.code : (e as DomainError).rule),
  );
const OTHER_KEY = `${KEY}-other`;

test.describe('CreateAccount use case (unit, fake provider and hasher)', () => {
  test('creates the payer at Mangopay, then the payer and its account; gives the payer back', async () => {
    const { provider, payers, signUp, accountOf } = setUp();
    const { payer, replayed } = await signUp();
    expect(replayed).toBe(false);
    expect(payer).toEqual({
      id: 'usr_000000000001',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'Ada@Example.com', // as typed: what Mangopay knows
      providerUserId: 'user_m_1',
      createdAt: '2026-12-17T15:00:00.000Z',
    });
    const { firstName, lastName, email } = input;
    expect(provider.calls).toEqual([
      { identity: { firstName, lastName, email }, key: KEY, requestId: context().requestId },
    ]);
    expect(await payers.findById(payer.id as never)).toMatchObject({ id: payer.id });
    expect(await accountOf('ada@example.com')).toEqual({
      id: 'acc_000000000002',
      email: 'ada@example.com',
      passwordHash: `hashed(${PASSWORD})`,
      role: 'user',
      payerId: payer.id,
      createdAt: new Date('2026-12-17T15:00:00.000Z'),
    });
  });

  test('the same e-mail in another case: EMAIL_ALREADY_USED, Mangopay is not asked, nothing is hashed', async () => {
    const { provider, hasher, signUp } = setUp();
    await signUp();
    const refused = signUp({ email: 'ADA@EXAMPLE.COM', idempotencyKey: OTHER_KEY });
    await expect(refused).rejects.toThrow('An account already has this e-mail: sign in');
    expect(await codeOf(refused)).toBe('EMAIL_ALREADY_USED');
    expect(provider.calls).toHaveLength(1);
    expect(hasher.hashed).toBe(1);
  });

  test('two simultaneous sign-ups with one e-mail: one account, one payer', async () => {
    const { provider, payers, signUp, accountOf } = setUp();
    provider.delayMs = 10; // both have found the e-mail free
    const outcomes = await Promise.all([codeOf(signUp()), codeOf(signUp({ idempotencyKey: OTHER_KEY }))]);
    expect([...outcomes].sort()).toEqual(['EMAIL_ALREADY_USED', 'no error']);
    expect(provider.calls).toHaveLength(2);
    const { payerId } = (await accountOf('ada@example.com')) as { payerId: string };
    const stored = await Promise.all(
      ['usr_000000000001', 'usr_000000000002', 'usr_000000000003', 'usr_000000000004'].map(id =>
        payers.findById(id as never),
      ),
    );
    expect(stored.filter(Boolean).map(p => p?.id)).toEqual([payerId]);
  });

  test('same key, same request: replayed, without Mangopay', async () => {
    const { provider, signUp } = setUp();
    const first = await signUp();
    expect(await signUp()).toEqual({ payer: first.payer, replayed: true });
    expect(provider.calls).toHaveLength(1);
  });

  test('same key, another password: IDEMPOTENCY_KEY_REUSED, and the first password stays', async () => {
    const { signUp, accountOf } = setUp();
    await signUp();
    const reused = signUp({ password: 'another sentence' });
    await expect(reused).rejects.toThrow('This Idempotency-Key was already used with a different body');
    expect(await codeOf(reused)).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await accountOf('ada@example.com')).toMatchObject({ passwordHash: `hashed(${PASSWORD})` });
  });

  test('same key, 10 other passwords: then 429 even with the right one, and nothing is compared any more', async () => {
    const { hasher, signUp } = setUp();
    await signUp();
    for (let i = 0; i < 10; i++) {
      expect(await codeOf(signUp({ password: `another sentence ${i}` }))).toBe('IDEMPOTENCY_KEY_REUSED');
    }
    await expect(signUp()).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS', details: { retryAfterSeconds: 900 } });
    expect(hasher.verified).toBe(10);
  });

  test('a replay with the right password forgets the attempts on this e-mail', async () => {
    const { signUp } = setUp();
    await signUp();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 9; i++) {
        expect(await codeOf(signUp({ password: 'another sentence' }))).toBe('IDEMPOTENCY_KEY_REUSED');
      }
      expect((await signUp()).replayed).toBe(true);
    }
  });

  test('same key and another password at the same time: one account, the other call is refused', async () => {
    const { provider, signUp } = setUp();
    provider.delayMs = 10;
    const outcomes = await Promise.all([codeOf(signUp()), codeOf(signUp({ password: 'another sentence' }))]);
    expect([...outcomes].sort()).toEqual(['IDEMPOTENCY_KEY_REUSED', 'no error']);
  });

  for (const change of [{ firstName: 'Augusta' }, { lastName: 'Byron' }, { email: 'other@example.com' }]) {
    test(`same key, other ${Object.keys(change)[0]}: IDEMPOTENCY_KEY_REUSED`, async () => {
      const { signUp } = setUp();
      await signUp();
      expect(await codeOf(signUp(change))).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  }

  for (const [what, change, code] of [
    ['no key', { idempotencyKey: undefined }, 'IDEMPOTENCY_KEY_REQUIRED'],
    ['a blank first name', { firstName: ' ' }, 'person-name'],
    ['a blank last name', { lastName: ' ' }, 'person-name'],
    ['an address that is not one', { email: 'ada' }, 'email-format'],
    ['a password of 11 characters', { password: 'x'.repeat(11) }, 'password-length'],
    ['a password of 129 characters', { password: 'x'.repeat(129) }, 'password-length'],
  ] as const) {
    test(`${what}: ${code}, nothing is hashed, Mangopay is not asked`, async () => {
      const { provider, hasher, signUp } = setUp();
      expect(await codeOf(signUp(change))).toBe(code);
      expect(hasher.hashed).toBe(0);
      expect(provider.calls).toEqual([]);
    });
  }

  test('too many passwords being hashed: refused before Mangopay, and the same key works later', async () => {
    const { provider, hasher, signUp } = setUp();
    hasher.failWith = new ApplicationError('TOO_MANY_ATTEMPTS', 'busy');
    expect(await codeOf(signUp())).toBe('TOO_MANY_ATTEMPTS');
    expect(provider.calls).toEqual([]);
    hasher.failWith = undefined;
    expect((await signUp()).replayed).toBe(false);
  });

  test('the admins of the environment are not stored yet: nobody signs up, perhaps with the e-mail of one', async () => {
    const { provider, signUp } = setUp(false);
    await expect(signUp()).rejects.toThrow('admins not stored');
    expect(provider.calls).toEqual([]);
  });

  test('Mangopay down: PROVIDER_UNAVAILABLE, no account, and the same key works later', async () => {
    const { provider, signUp, accountOf } = setUp();
    provider.failWith = failure('UNAVAILABLE');
    expect(await codeOf(signUp())).toBe('PROVIDER_UNAVAILABLE');
    expect(await accountOf('ada@example.com')).toBeUndefined();
    provider.failWith = undefined;
    expect((await signUp()).replayed).toBe(false);
  });

  test('killed once the account is stored, before the answer: the same key says that the e-mail is used, and Mangopay is asked once', async () => {
    const { store, endLease } = interruptedIdempotencyFor(payerResponseCodec);
    const { provider, signUp, accountOf } = setUp(true, store);
    await expect(signUp()).rejects.toThrow('process killed');
    const account = await accountOf('ada@example.com');
    expect(account).toMatchObject({ role: 'user', passwordHash: `hashed(${PASSWORD})` });
    expect(await codeOf(signUp())).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    endLease();
    expect(await codeOf(signUp())).toBe('EMAIL_ALREADY_USED'); // true: the person can sign in
    expect(await accountOf('ada@example.com')).toEqual(account);
    expect(provider.calls).toHaveLength(1);
  });

  test('a payer that exists already (POST /users with the same key and body) is not given to the account', async () => {
    const { payers, signUp, accountOf } = setUp();
    const { firstName, lastName, id } = aPayer();
    const identity = { firstName, lastName, email: aPayer().email };
    const existing = registerPayer(identity, { id, providerUserId: 'user_m_1' }, new Date(0));
    await payers.save(existing);
    const signUpAgain = signUp({ ...identity });
    expect(await codeOf(signUpAgain)).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await accountOf(identity.email)).toBeUndefined();
  });
});
