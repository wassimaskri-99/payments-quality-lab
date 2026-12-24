import { DomainError } from '../shared/domain-error.js';

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type PayinId = Brand<string, 'PayinId'>;
/** Where Mangopay sends the payer back. */
export type ReturnUrl = Brand<string, 'ReturnUrl'>;
export type Currency = 'EUR' | 'USD' | 'GBP';
/** An amount in integer cents: never a float. */
export type Money = Brand<{ readonly value: number; readonly currency: Currency }, 'Money'>;

const PAYIN_ID = /^pay_[a-z0-9]{12}$/;
const CURRENCIES: readonly string[] = ['EUR', 'USD', 'GBP'] satisfies Currency[];
const MAX_CENTS = 1_000_000;
const MAX_RETURN_URL = 220; // limit of Mangopay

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

export const ReturnUrl = {
  parse(raw: string): ReturnUrl {
    const web = URL.canParse(raw) && /^https?:$/.test(new URL(raw).protocol);
    if (!web || raw.length > MAX_RETURN_URL) {
      throw new DomainError('return-url', `returnUrl is an http(s) address of ${MAX_RETURN_URL} characters at most`);
    }
    return raw as ReturnUrl;
  },
};
