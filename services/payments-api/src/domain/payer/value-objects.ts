import { DomainError } from '../shared/domain-error.js';

// Value objects: a value that exists is a valid value. Built only through the factories below.
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type PayerId = Brand<string, 'PayerId'>;
export type PersonName = Brand<string, 'PersonName'>;
export type Email = Brand<string, 'Email'>;

const PAYER_ID = /^usr_[a-z0-9]{12}$/;
// pragmatic RFC 5322 subset: local@domain.tld, max 254 chars
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** PostgreSQL stores neither U+0000 nor half of a surrogate pair: refuse them before any side effect. */
const isStorable = (raw: string): boolean => !raw.includes('\0') && !/\p{Surrogate}/u.test(raw);

export const PayerId = {
  parse(raw: string): PayerId {
    if (!PAYER_ID.test(raw)) throw new DomainError('payer-id-format', `Invalid payer id: ${raw}`);
    return raw as PayerId;
  },
};

export const PersonName = {
  parse(raw: string, field: string): PersonName {
    if (raw.trim().length === 0 || raw.length > 100) {
      throw new DomainError('person-name', `${field} must be 1 to 100 characters`);
    }
    if (!isStorable(raw)) throw new DomainError('person-name', `${field} contains a character that is not allowed`);
    return raw as PersonName;
  },
};

export const Email = {
  parse(raw: string): Email {
    // the message never repeats the value: an email is personal data (logs, error bodies)
    if (raw.length > 254 || !EMAIL.test(raw) || !isStorable(raw))
      throw new DomainError('email-format', 'Invalid email format');
    return raw as Email;
  },
};
