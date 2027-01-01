import { Email } from '../payer/value-objects.js';
import { DomainError } from '../shared/domain-error.js';
import { lengthOf } from '../shared/text-length.js';

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type AccountId = Brand<string, 'AccountId'>;
/** The e-mail somebody signs in with: in lower case, so that one person has one account. */
export type LoginEmail = Brand<string, 'LoginEmail'>;
/** In clear, after NFKC: only to be hashed. Never stored, logged or put in an error. */
export type Password = Brand<string, 'Password'>;

const ACCOUNT_ID = /^acc_[a-z0-9]{12}$/;
const MIN_PASSWORD = 12;
const MAX_PASSWORD = 128;

export const AccountId = {
  parse(raw: string): AccountId {
    if (!ACCOUNT_ID.test(raw)) throw new DomainError('account-id-format', 'Invalid account id');
    return raw as AccountId;
  },
};

export const LoginEmail = {
  parse: (raw: string): LoginEmail => Email.parse(raw.toLowerCase()) as string as LoginEmail,
};

export const Password = {
  /** A new password. The length is the only rule (docs/adr/0014-accounts-sessions-authorisation.md). */
  choose(raw: string): Password {
    const password = Password.typed(raw);
    const length = lengthOf(password);
    if (length < MIN_PASSWORD || length > MAX_PASSWORD) {
      throw new DomainError('password-length', `A password has ${MIN_PASSWORD} to ${MAX_PASSWORD} characters`);
    }
    return password;
  },
  /** A password to compare: NFKC, because two keyboards can write the same character in two ways. */
  typed: (raw: string): Password => raw.normalize('NFKC') as Password,
};
