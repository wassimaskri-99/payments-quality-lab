import { DomainError } from '../shared/domain-error.js';
import { lengthOf } from '../shared/text-length.js';

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type PayinId = Brand<string, 'PayinId'>;
/** Where Mangopay sends the payer back. */
export type ReturnUrl = Brand<string, 'ReturnUrl'>;
/** Scheme, host and port of a site the payer may be sent back to, as a browser writes them (`URL.origin`). */
export type ReturnOrigin = Brand<string, 'ReturnOrigin'>;
export type Currency = 'EUR' | 'USD' | 'GBP';
/** An amount in integer cents: never a float. */
export type Money = Brand<{ readonly value: number; readonly currency: Currency }, 'Money'>;

const PAYIN_ID = /^pay_[a-z0-9]{12}$/;
const CURRENCIES: readonly string[] = ['EUR', 'USD', 'GBP'] satisfies Currency[];
const MAX_CENTS = 1_000_000;
const MAX_RETURN_URL = 220; // limit of Mangopay
const ORIGIN_ONLY = /^https?:\/\/[^/\\?#@*\s]+\/?$/i;
/** Browsers read "\" as "/" and drop control characters; other parsers do not, and may find another host in the same address. */
const READ_DIFFERENTLY = /[\\\s\p{Cc}]/u;

export const PayinId = {
  is: (raw: string): raw is PayinId => PAYIN_ID.test(raw),
  parse(raw: string): PayinId {
    if (!PayinId.is(raw)) throw new DomainError('payin-id-format', `Invalid pay-in id: ${raw}`);
    return raw;
  },
};

export const Money = {
  create(value: number, currency: string): Money {
    if (!Number.isInteger(value) || value < 1 || value > MAX_CENTS) {
      throw new DomainError('money-amount', `An amount is an integer from 1 to ${MAX_CENTS} cents`);
    }
    if (!CURRENCIES.includes(currency)) {
      throw new DomainError('money-currency', `A currency is one of ${CURRENCIES.join(', ')}`);
    }
    return { value, currency } as Money;
  },
};

export const ReturnOrigin = {
  parse(raw: string): ReturnOrigin {
    if (!ORIGIN_ONLY.test(raw) || !URL.canParse(raw)) {
      throw new DomainError('return-origin', 'An origin is http(s)://host[:port], without path, user or wildcard');
    }
    return new URL(raw).origin as ReturnOrigin;
  },
};

export const ReturnUrl = {
  /** `allowed`: the origins a payer may be sent back to; undefined = all of them. */
  parse(raw: string, allowed?: readonly ReturnOrigin[]): ReturnUrl {
    const web = URL.canParse(raw) && /^https?:$/.test(new URL(raw).protocol);
    if (!web || lengthOf(raw) > MAX_RETURN_URL) {
      throw new DomainError('return-url', `returnUrl is an http(s) address of ${MAX_RETURN_URL} characters at most`);
    }
    if (allowed && !isOn(raw, allowed)) {
      throw new DomainError('return-url-origin', 'returnUrl is not on an allowed origin');
    }
    return raw as ReturnUrl;
  },
};

/** Whole origins are compared, never the start of the address: "https://shop.example.com@evil.com" is evil.com. */
const isOn = (raw: string, allowed: readonly string[]): boolean =>
  !READ_DIFFERENTLY.test(raw) && allowed.includes(new URL(raw).origin);
