import { expect, test } from '@playwright/test';
import { loadConfig } from '@payments-api/main/config';
import { untilDone } from '@payments-api/main/until-done';
import { aHash } from '@support/suites/account-repository.suite';

const messageOf = (env: Record<string, string>): string => {
  try {
    loadConfig(env);
    return 'accepted';
  } catch (error) {
    return (error as Error).message;
  }
};

test.describe('main/config, accounts and sessions (unit)', () => {
  test('defaults: no admin, 8 hours, a cookie for https only', () => {
    const expected = { admins: [], sessionTtlMs: 28_800_000, secureCookie: true };
    expect(loadConfig({}).accounts).toEqual(expected);
    // docker compose passes them empty
    expect(loadConfig({ ADMIN_ACCOUNTS: '', SESSION_COOKIE_SECURE: '', SESSION_TTL_MINUTES: '' }).accounts).toEqual(
      expected,
    );
  });

  test('ADMIN_ACCOUNTS: a list of email=hash, trimmed, the e-mail in lower case', () => {
    const [first, second] = [aHash(), aHash()];
    const { admins } = loadConfig({ ADMIN_ACCOUNTS: `Root@Example.com=${first} , a=b@example.com=${second}` }).accounts;
    expect(admins).toEqual([
      { email: 'root@example.com', passwordHash: first },
      { email: 'a=b@example.com', passwordHash: second },
    ]);
  });

  for (const [what, list, message] of [
    ['a password in clear', 'root@example.com=a sentence is easier', 'entry 1'],
    ['no hash', 'root@example.com', 'entry 1'],
    ['what is not an e-mail', `root=${aHash()}`, 'entry 1'],
    ['an empty second entry', `root@example.com=${aHash()},`, 'entry 2'],
    ['one e-mail twice', `root@example.com=${aHash()},ROOT@example.com=${aHash()}`, 'the same e-mail twice'],
  ] as const) {
    test(`ADMIN_ACCOUNTS with ${what} stops the start, without repeating it`, () => {
      const refused = messageOf({ ADMIN_ACCOUNTS: list });
      expect(refused).toContain('ADMIN_ACCOUNTS');
      expect(refused).toContain(message);
      expect(refused).not.toMatch(/root|sentence|scrypt/i);
    });
  }

  for (const [name, value] of [
    ['SESSION_COOKIE_SECURE', 'false'],
    ['SESSION_TTL_MINUTES', '0'],
    ['SESSION_TTL_MINUTES', '10081'],
  ] as const) {
    test(`refuses ${name}=${value} at start-up`, () => expect(messageOf({ [name]: value })).toContain(name));
  }
});

test.describe('untilDone (unit)', () => {
  test('one run for all the callers; after a failure the next caller runs it again, after a success nobody does', async () => {
    const answers = [new Error('down'), undefined];
    let runs = 0;
    const once = untilDone(async () => {
      const answer = answers[runs++];
      if (answer) throw answer;
    });
    const [first, second] = [once(), once()];
    await expect(first).rejects.toThrow('down');
    await expect(second).rejects.toThrow('down');
    expect(runs).toBe(1);
    await Promise.all([once(), once()]);
    await once();
    expect(runs).toBe(2);
  });
});
