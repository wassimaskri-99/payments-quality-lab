import { test, expect } from '@playwright/test';
import { type PayinOutcome, settlePayin } from '@payments-api/domain/payin/payin';
import { Money, PayinId } from '@payments-api/domain/payin/value-objects';
import { DomainError } from '@payments-api/domain/shared/domain-error';
import { aPayin } from '@support/payment-events';
import { aPayer } from '@support/suites/payer-repository.suite';

/** Rule and message of the DomainError thrown; fails when nothing is thrown. */
function refusal(action: () => unknown): [rule: string, message: string] {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    return [(error as DomainError).rule, (error as DomainError).message];
  }
  throw new Error('accepted');
}

test.describe('Pay-in (unit)', () => {
  const later = new Date('2026-12-18T11:00:00.000Z');
  const succeeded: PayinOutcome = { status: 'SUCCEEDED' };
  const failed: PayinOutcome = { status: 'FAILED', failureCode: '101001' };

  test('starts CREATED, updated when it was created', () => {
    const payin = aPayin(aPayer().id);
    expect(payin.status).toBe('CREATED');
    expect(payin.updatedAt).toEqual(payin.createdAt);
    expect(payin.failureCode).toBeUndefined();
  });

  for (const outcome of [succeeded, failed, { status: 'FAILED' } as const]) {
    test(`CREATED -> ${JSON.stringify(outcome)} is allowed and keeps the rest`, () => {
      const payin = aPayin(aPayer().id);
      expect(settlePayin(payin, outcome, later)).toEqual({ ...payin, ...outcome, updatedAt: later });
    });
  }

  for (const [from, to] of [
    [succeeded, failed],
    [succeeded, succeeded],
    [failed, succeeded],
    [failed, failed],
  ] as const) {
    test(`${from.status} -> ${to.status} is refused: a final status never changes`, () => {
      const payin = settlePayin(aPayin(aPayer().id), from, later);
      expect(refusal(() => settlePayin(payin, to, later))).toEqual([
        'payin-transition',
        `A pay-in cannot go from ${from.status} to ${to.status}`,
      ]);
    });
  }

  test('a pay-in can end at the moment it starts, never before', () => {
    const payin = aPayin(aPayer().id);
    expect(settlePayin(payin, succeeded, payin.createdAt).status).toBe('SUCCEEDED');
    const before = new Date(payin.createdAt.getTime() - 1);
    expect(refusal(() => settlePayin(payin, succeeded, before))).toEqual([
      'payin-date',
      'A pay-in cannot end before it starts',
    ]);
  });

  for (const failureCode of ['', '10100', '1010011', 'x101001', '101001x', 'ABCDEF']) {
    test(`failure code "${failureCode}" is refused`, () => {
      const payin = aPayin(aPayer().id);
      expect(refusal(() => settlePayin(payin, { status: 'FAILED', failureCode }, later))).toEqual([
        'payin-failure-code',
        'A failure code has 6 digits',
      ]);
    });
  }

  for (const id of ['pay_0123456789ab', 'pay_zzzzzzzzzzzz']) {
    test(`pay-in id ${id} is accepted`, () => {
      expect(PayinId.parse(id)).toBe(id);
    });
  }
  for (const id of [
    '',
    'usr_0123456789ab',
    'pay_0123456789a',
    'pay_0123456789abc',
    'pay_0123456789AB',
    'xpay_0123456789ab',
  ]) {
    test(`pay-in id "${id}" is refused`, () => {
      expect(refusal(() => PayinId.parse(id))).toEqual(['payin-id-format', `Invalid pay-in id: ${id}`]);
    });
  }
});

test.describe('Money (unit)', () => {
  for (const value of [1, 1_000_000]) {
    for (const currency of ['EUR', 'USD', 'GBP']) {
      test(`${value} cents ${currency} is accepted`, () => {
        expect(Money.create(value, currency)).toEqual({ value, currency });
      });
    }
  }
  for (const value of [0, -1, 1_000_001, 10.5, NaN, Infinity]) {
    test(`${value} cents is refused`, () => {
      expect(refusal(() => Money.create(value, 'EUR'))).toEqual([
        'money-amount',
        'An amount is an integer from 1 to 1000000 cents',
      ]);
    });
  }
  for (const currency of ['', 'eur', 'CHF', 'EURO']) {
    test(`currency "${currency}" is refused`, () => {
      expect(refusal(() => Money.create(100, currency))).toEqual([
        'money-currency',
        'A currency is one of EUR, USD, GBP',
      ]);
    });
  }
});
