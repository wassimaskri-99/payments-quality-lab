import { formatCurrency } from '@angular/common';
import { Pipe, type PipeTransform } from '@angular/core';
import type { Currency } from '../domain/payment';

/** "1 234,56 €": an amount in cents never goes without its currency. */
export const money = (cents: number, currency: Currency): string =>
  formatCurrency(cents / 100, 'fr', SYMBOL[currency], currency, '1.2-2');

const SYMBOL: Readonly<Record<Currency, string>> = { EUR: '€', USD: '$US', GBP: '£GB' };

@Pipe({ name: 'money' })
export class MoneyPipe implements PipeTransform {
  readonly transform = money;
}
