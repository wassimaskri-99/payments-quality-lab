import { expect, test } from '@playwright/test';
import { openUserAccount } from '@payments-api/domain/account/account';
import { AccountId, LoginEmail, Password } from '@payments-api/domain/account/value-objects';
import { PayerId } from '@payments-api/domain/payer/value-objects';
import type { DomainError } from '@payments-api/domain/shared/domain-error';

const ruleOf = (work: () => unknown): string => {
  try {
    work();
    return 'accepted';
  } catch (error) {
    return (error as DomainError).rule;
  }
};

test.describe('Password (unit)', () => {
  for (const [length, outcome] of [
    [11, 'password-length'],
    [12, 'accepted'],
    [128, 'accepted'],
    [129, 'password-length'],
  ] as const) {
    test(`${length} characters: ${outcome}, also outside the basic plane`, () => {
      expect(ruleOf(() => Password.choose('x'.repeat(length)))).toBe(outcome);
      expect(ruleOf(() => Password.choose('\u{1F511}'.repeat(length)))).toBe(outcome);
    });
  }

  test('no composition rule: spaces only, or one letter again and again, are accepted', () => {
    expect(Password.choose(' '.repeat(12))).toBe(' '.repeat(12));
  });

  test('two ways to type the same characters are the same password (NFKC)', () => {
    const [composed, decomposed] = ['caf\u00e9 au lait 1', 'cafe\u0301 au lait 1'];
    expect(Password.choose(decomposed)).toBe(Password.choose(composed));
    expect(Password.typed(decomposed)).toBe(Password.choose(composed));
  });

  test('the length is counted after NFKC: a ligature is two letters', () => {
    expect(ruleOf(() => Password.choose(`\ufb01${'x'.repeat(10)}`))).toBe('accepted');
    expect(ruleOf(() => Password.choose(`\ufb01${'x'.repeat(127)}`))).toBe('password-length');
  });

  test('a password typed to sign in has no rule of length: a wrong one is wrong, not invalid', () => {
    expect(Password.typed('short')).toBe('short');
  });

  test('the message never repeats the password', () => {
    expect(() => Password.choose('hunter2')).toThrow('A password has 12 to 128 characters');
  });
});

test.describe('LoginEmail and AccountId (unit)', () => {
  test('an e-mail is compared in lower case', () => {
    expect(LoginEmail.parse('Ada.LOVELACE@Example.com')).toBe('ada.lovelace@example.com');
  });

  test('what is not an e-mail is refused, without repeating it', () => {
    expect(() => LoginEmail.parse('Ada')).toThrow('Invalid email format');
  });

  for (const id of ['acc_0123456789ab', 'acc_zzzzzzzzzzzz']) {
    test(`${id} is an account id`, () => expect(AccountId.parse(id)).toBe(id));
  }
  for (const id of [
    'usr_0123456789ab',
    'acc_0123456789a',
    'acc_0123456789abc',
    'xacc_0123456789ab',
    'acc_0123456789AB',
  ]) {
    test(`${id} is not an account id`, () => {
      expect(() => AccountId.parse(id)).toThrow('Invalid account id');
      expect(ruleOf(() => AccountId.parse(id))).toBe('account-id-format');
    });
  }
});

test('the account of a user belongs to its payer', () => {
  const account = {
    id: AccountId.parse('acc_0123456789ab'),
    email: LoginEmail.parse('ada@example.com'),
    passwordHash: 'hash',
    payerId: PayerId.parse('usr_0123456789ab'),
    createdAt: new Date('2026-12-25T10:00:00.000Z'),
  };
  expect(openUserAccount(account)).toEqual({ ...account, role: 'user' });
});
