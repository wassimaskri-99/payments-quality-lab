import { randomBytes } from 'node:crypto';
import { expect, type test as baseTest } from '@playwright/test';
import type { LoginAttempts } from '@payments-api/application/ports/login-attempts';
import type { SessionRepository } from '@payments-api/application/ports/session-repository';
import { type Account, openAdminAccount, type UserAccount } from '@payments-api/domain/account/account';
import { AccountId, LoginEmail } from '@payments-api/domain/account/value-objects';
import { type AccountStorage, aHash, aUserAccount } from './account-repository.suite';
import { aPayer } from './payer-repository.suite';

export interface SessionStorage extends AccountStorage {
  readonly sessions: SessionRepository;
  readonly attempts: LoginAttempts;
}

const at = (ms: number) => new Date(Date.parse('2026-12-25T10:00:00.000Z') + ms);
const aSha256 = () => randomBytes(32).toString('hex');

export function anAdmin() {
  const unique = randomBytes(6).toString('hex');
  const [id, email] = [AccountId.parse(`acc_${unique}`), LoginEmail.parse(`root.${unique}@example.com`)];
  return openAdminAccount({ id, email, passwordHash: aHash(), createdAt: at(0) });
}

// One suite for the ports SessionRepository and LoginAttempts, and for the admins of AccountRepository, against memory
// (unit) and PostgreSQL (persistence).
export function sessionStorageSuite(test: typeof baseTest, adapter: string, storage: () => SessionStorage) {
  const stored = async <T extends Account>(account: T): Promise<T> => {
    await storage().unitOfWork.run(async ({ accounts }) => expect(await accounts.create(account)).toBe(true));
    return account;
  };
  const aUser = async () => {
    const payer = await storage().payers.save(aPayer());
    return stored(aUserAccount(payer.id));
  };
  const open = async (account: Account, expiresAt = at(1000)) => {
    const tokenHash = aSha256();
    expect(await storage().sessions.open({ tokenHash, account, createdAt: at(0), expiresAt })).toBe(true);
    return tokenHash;
  };
  const find = (tokenHash: string, now = at(0)) => storage().sessions.find(tokenHash, now);

  test.describe(`SessionRepository contract — ${adapter}`, () => {
    test('a session gives its account back until it expires', async () => {
      for (const account of [await aUser(), await stored(anAdmin())]) {
        const session = await open(account);
        expect(await find(session)).toEqual({ account, expiresAt: at(1000) });
        expect(await find(session, at(999))).toBeDefined();
        expect(await find(session, at(1000))).toBeUndefined();
      }
      expect(await find(aSha256())).toBeUndefined();
    });

    test('closing one session leaves the others', async () => {
      const account = await aUser();
      const [first, second] = [await open(account), await open(account)];
      await storage().sessions.close(first);
      await storage().sessions.close(aSha256());
      expect(await find(first)).toBeUndefined();
      expect(await find(second)).toBeDefined();
    });

    test('closing every session of an account leaves those of the others, and is undone with its unit of work', async () => {
      const [account, other] = [await aUser(), await aUser()];
      const sessions = [await open(account), await open(account), await open(other)];
      const found = async () => (await Promise.all(sessions.map(s => find(s)))).map(Boolean);
      const failed = storage().unitOfWork.run(async stores => {
        await stores.sessions.closeAllOf(account.id);
        throw new Error('broken on purpose');
      });
      await expect(failed).rejects.toThrow('broken on purpose');
      expect(await found()).toEqual([true, true, true]);
      await storage().unitOfWork.run(stores => stores.sessions.closeAllOf(account.id));
      expect(await found()).toEqual([false, false, true]);
    });

    test('every session but one: only that one is left, and it does not protect the one of another account', async () => {
      const [account, other] = [await aUser(), await aUser()];
      const [kept, closed, theirs] = [await open(account), await open(account), await open(other)];
      const found = async () => (await Promise.all([kept, closed, theirs].map(s => find(s)))).map(Boolean);
      await storage().unitOfWork.run(stores => stores.sessions.closeAllOf(account.id, kept));
      expect(await found()).toEqual([true, false, true]);
      await storage().unitOfWork.run(stores => stores.sessions.closeAllOf(account.id, theirs));
      expect(await found()).toEqual([false, false, true]);
    });

    test('an admin disabled or given another password after it was read: no session', async () => {
      const [disabled, changed] = [await stored(anAdmin()), await stored(anAdmin())];
      const before = await open(disabled);
      await storage().unitOfWork.run(async ({ accounts }) => {
        await accounts.updateAdmin({ ...disabled, disabledAt: at(1) });
        await accounts.updateAdmin({ ...changed, passwordHash: aHash() });
      });
      for (const account of [disabled, changed]) {
        const session = { tokenHash: aSha256(), account, createdAt: at(0), expiresAt: at(1000) };
        expect(await storage().sessions.open(session)).toBe(false);
        expect(await find(session.tokenHash)).toBeUndefined();
      }
      expect(await find(before)).toBeUndefined(); // opened before: an admin that is disabled has no session
    });

    test('the purge deletes the expired sessions only', async () => {
      const account = await aUser();
      const [old, recent] = [await open(account, at(10)), await open(account, at(11))];
      expect(await storage().sessions.purgeExpired(at(10))).toBeGreaterThanOrEqual(1);
      expect([await find(old), await find(recent)].map(Boolean)).toEqual([false, true]);
    });
  });

  test.describe(`Password of a user, AccountRepository contract — ${adapter}`, () => {
    const change = (user: UserAccount, hash: string) =>
      storage().unitOfWork.run(({ accounts }) => accounts.changePassword(user, hash));

    test('the hash is replaced, nothing else; undone with its unit of work', async () => {
      const [user, other] = [await aUser(), await aUser()];
      const hash = aHash();
      const failed = storage().unitOfWork.run(async ({ accounts }) => {
        await accounts.changePassword(user, hash);
        throw new Error('broken on purpose');
      });
      await expect(failed).rejects.toThrow('broken on purpose');
      expect(await storage().accounts.findByEmail(user.email)).toEqual(user);
      expect(await change(user, hash)).toBe(true);
      expect(await storage().accounts.findByEmail(user.email)).toEqual({ ...user, passwordHash: hash });
      expect(await storage().accounts.findByEmail(other.email)).toEqual(other);
    });

    test('changed since it was read, or never stored: false, nothing written', async () => {
      const user = await aUser();
      const [first, second] = [aHash(), aHash()];
      expect(await change(user, first)).toBe(true);
      expect(await change(user, second)).toBe(false);
      expect((await storage().accounts.findByEmail(user.email))?.passwordHash).toBe(first);
      expect(await change(aUserAccount(user.payerId), second)).toBe(false);
    });

    test('10 changes at once from the same password: one wins', async () => {
      const user = await aUser();
      const hashes = Array.from({ length: 10 }, aHash);
      const changed = await Promise.all(hashes.map(hash => change(user, hash)));
      expect(changed.filter(Boolean)).toHaveLength(1);
      const winner = hashes[changed.indexOf(true)];
      expect((await storage().accounts.findByEmail(user.email))?.passwordHash).toBe(winner);
    });

    test('a session opened with the password of before is refused once it has changed', async () => {
      const user = await aUser();
      await change(user, aHash());
      const session = { tokenHash: aSha256(), account: user, createdAt: at(0), expiresAt: at(1000) };
      expect(await storage().sessions.open(session)).toBe(false);
    });
  });

  test.describe(`Admins of the AccountRepository contract — ${adapter}`, () => {
    const adminsAmong = async (ids: readonly string[]) =>
      (await storage().unitOfWork.run(({ accounts }) => accounts.findAdmins())).filter(a => ids.includes(a.id));

    test('admins are listed, not users; an update is read back, and undone with its unit of work', async () => {
      const user = await aUser();
      const [first, second] = [await stored(anAdmin()), await stored(anAdmin())];
      const ids = [first.id, second.id, user.id];
      expect(await adminsAmong(ids)).toHaveLength(2);
      const updated = { ...first, passwordHash: aHash(), disabledAt: at(5) };
      const failed = storage().unitOfWork.run(async ({ accounts }) => {
        await accounts.updateAdmin(updated);
        throw new Error('broken on purpose');
      });
      await expect(failed).rejects.toThrow('broken on purpose');
      expect(await storage().accounts.findByEmail(first.email)).toEqual(first);
      await storage().unitOfWork.run(({ accounts }) => accounts.updateAdmin(updated));
      expect(await storage().accounts.findByEmail(first.email)).toEqual(updated);
      expect(await storage().accounts.findByEmail(second.email)).toEqual(second);
      await storage().unitOfWork.run(({ accounts }) => accounts.updateAdmin(first)); // enabled again
      expect(await storage().accounts.findByEmail(first.email)).toEqual(first);
    });
  });

  test.describe(`LoginAttempts contract — ${adapter}`, () => {
    const WINDOW = 1000;
    const count = (emailHash: string, now: Date) => storage().attempts.count(emailHash, now, WINDOW);

    test('attempts are counted in a window that starts with the first one, then from 1 again', async () => {
      const email = aSha256();
      expect(await count(email, at(0))).toEqual({ attempts: 1, until: at(1000) });
      expect(await count(email, at(500))).toEqual({ attempts: 2, until: at(1000) });
      expect(await count(email, at(999))).toEqual({ attempts: 3, until: at(1000) });
      expect(await count(email, at(1000))).toEqual({ attempts: 1, until: at(2000) });
      expect(await count(aSha256(), at(1000))).toMatchObject({ attempts: 1 });
    });

    test('20 simultaneous attempts are all counted', async () => {
      const email = aSha256();
      const counted = await Promise.all(Array.from({ length: 20 }, () => count(email, at(0))));
      expect(counted.map(c => c.attempts).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    });

    test('forgotten, or purged once the window is over', async () => {
      const [forgotten, old, recent] = [aSha256(), aSha256(), aSha256()];
      await count(forgotten, at(0));
      await storage().attempts.forget(forgotten);
      expect(await count(forgotten, at(1))).toMatchObject({ attempts: 1 });
      await count(old, at(0));
      await count(recent, at(500));
      expect(await storage().attempts.purgeExpired(at(1000))).toBeGreaterThanOrEqual(1);
      expect(await count(recent, at(999))).toMatchObject({ attempts: 2 });
      expect(await count(old, at(999))).toMatchObject({ attempts: 1 }); // counted at 0: only a purge explains it
    });
  });
}
