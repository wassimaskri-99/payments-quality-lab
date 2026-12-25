import { DomainError } from '../shared/domain-error.js';

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type PayinId = Brand<string, 'PayinId'>;
export type Currency = 'EUR' | 'USD' | 'GBP';
/** An amount in integer cents: never a float. */
export type Money = Brand<{ readonly value: number; readonly currency: Currency }, 'Money'>;

const PAYIN_ID = /^pay_[a-z0-9]{12}$/;
const CURRENCIES: readonly string[] = ['EUR', 'USD', 'GBP'] satisfies Currency[];
const MAX_CENTS = 1_000_000;

export const PayinId = {
  parse(raw: string): PayinId {
    if (!PAYIN_ID.test(raw)) throw new DomainError('payin-id-format', `Invalid pay-in id: ${raw}`);
    return raw as PayinId;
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
