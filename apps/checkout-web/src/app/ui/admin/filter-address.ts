import type { Params } from '@angular/router';
import { checkFilters, type FilterName, type PaymentFilters, type RawFilters } from '../../domain/payment-filters';
import { typedAmount } from '../../domain/refund';

/** Name of each filter in the address of the page. */
const PARAMETER: Readonly<Record<FilterName, string>> = {
  id: 'numero',
  payerId: 'payeur',
  status: 'statut',
  refundStatus: 'remboursement',
  currency: 'devise',
  minInCents: 'min',
  maxInCents: 'max',
  fromDay: 'du',
  toDay: 'au',
};
const NAMES = Object.keys(PARAMETER) as FilterName[];

/** What a form shows for these filters. */
export const typedFilters = (filters: PaymentFilters): Record<FilterName, string> =>
  Object.fromEntries(
    NAMES.map(name => {
      const value = filters[name] ?? '';
      return [name, typeof value === 'number' ? typedAmount(value) : value];
    }),
  ) as Record<FilterName, string>;

/** Query of the address: a list can be reloaded, kept or sent to a colleague. */
export const toAddress = (filters: PaymentFilters): Params =>
  Object.fromEntries(
    Object.entries(typedFilters(filters))
      .filter(([, value]) => value !== '')
      .map(([name, value]) => [PARAMETER[name as FilterName], value]),
  );

/** Anybody can write in an address: what cannot be read is ignored. */
export function fromAddress(query: Params): PaymentFilters {
  const raw = NAMES.map(name => [name, query[PARAMETER[name]] as unknown] as const);
  return checkFilters(Object.fromEntries(raw.filter(([, value]) => typeof value === 'string')) as RawFilters).filters;
}
