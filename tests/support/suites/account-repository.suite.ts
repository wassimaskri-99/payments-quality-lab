import { randomBytes } from 'node:crypto';
import { expect, type test as baseTest } from '@playwright/test';
import type { AccountRepository } from '@payments-api/application/ports/account-repository';
import type { PayerRepository } from '@payments-api/application/ports/payer-repository';
import type { UnitOfWork } from '@payments-api/application/ports/unit-of-work';
import { openUserAccount, type UserAccount } from '@payments-api/domain/account/account';
import { AccountId, LoginEmail } from '@payments-api/domain/account/value-objects';
import type { PayerId } from '@payments-api/domain/payer/value-objects';
import { aPayer } from './payer-repository.suite';

/** Has the form of a hash; nobody knows its password. */
export const aHash = () =>
  `scrypt:16384:8:5:${randomBytes(16).toString('base64url')}:${randomBytes(32).toString('base64url')}`;

export function aUserAccount(payerId: PayerId, changes: Partial<UserAccount> = {}): UserAccount {
  const unique = randomBytes(6).toString('hex');
  return openUserAccount({
    id: AccountId.parse(`acc_${unique}`),
    email: LoginEmail.parse(`zoé.o'brien.${unique}@example.com`),
    passwordHash: aHash(),
    payerId,
    createdAt: new Date('2026-12-25T10:00:00.123Z'),
    ...changes,
  });
}

export interface AccountStorage {
  readonly unitOfWork: UnitOfWork;
  readonly payers: PayerRepository;
  readonly accounts: Pick<AccountRepository, 'findByEmail'>;
}

// One suite for the port AccountRepository, against memory (unit) and PostgreSQL (persistence).
export function accountRepositorySuite(test: typeof baseTest, adapter: string, storage: () => AccountStorage) {
  /** Payer and account in one unit of work, like CreateAccount; false = nothing kept. */
  const register = (payer = aPayer(), account = aUserAccount(payer.id)) =>
    storage()
      .unitOfWork.run(async ({ payers, accounts }) => {
        await payers.save(payer);
        if (!(await accounts.create(account))) throw new Error('e-mail taken');
      })
      .then(
        () => true,
        (error: Error) => {
          expect(error.message).toBe('e-mail taken');
          return false;
        },
      );

  test.describe(`AccountRepository contract — ${adapter}`, () => {
    test('a stored account is read back identical by its e-mail', async () => {
      const payer = aPayer();
      const account = aUserAccount(payer.id);
      expect(await register(payer, account)).toBe(true);
      expect(await storage().accounts.findByEmail(account.email)).toEqual(account);
      expect(await storage().accounts.findByEmail(LoginEmail.parse('nobody@example.com'))).toBeUndefined();
    });

    test('an e-mail already used: false, and the payer of the same unit of work is not kept', async () => {
      const [first, second] = [aPayer(), aPayer()];
      const account = aUserAccount(first.id);
      await register(first, account);
      expect(await register(second, aUserAccount(second.id, { email: account.email }))).toBe(false);
      expect(await storage().accounts.findByEmail(account.email)).toEqual(account);
      expect(await storage().payers.findById(second.id)).toBeUndefined();
    });

    test('10 simultaneous accounts with one e-mail: one is stored, with its payer', async () => {
      const people = Array.from({ length: 10 }, () => aPayer());
      const { email } = aUserAccount(people[0]!.id);
      const outcomes = await Promise.all(people.map(p => register(p, aUserAccount(p.id, { email }))));
      expect(outcomes.filter(Boolean)).toHaveLength(1);
      const stored = await Promise.all(people.map(p => storage().payers.findById(p.id)));
      expect(stored.map(Boolean)).toEqual(outcomes);
    });

    test('an e-mail refused because of a unit of work that then fails is free again', async () => {
      const [first, second] = [aPayer(), aPayer()];
      const { email } = aUserAccount(first.id);
      const failed = storage().unitOfWork.run(async ({ payers, accounts }) => {
        await payers.save(first);
        await accounts.create(aUserAccount(first.id, { email }));
        throw new Error('broken on purpose');
      });
      const next = register(second, aUserAccount(second.id, { email }));
      await expect(failed).rejects.toThrow('broken on purpose');
      expect(await next).toBe(true);
      expect(await storage().payers.findById(first.id)).toBeUndefined();
    });

    test('a payer has one account at most, and an account needs its payer', async () => {
      const payer = aPayer();
      await register(payer);
      const create = (payerId: PayerId) =>
        storage().unitOfWork.run(({ accounts }) => accounts.create(aUserAccount(payerId)));
      await expect(create(payer.id)).rejects.toThrow();
      await expect(create(aPayer().id)).rejects.toThrow();
    });
  });
}
