import type { Payer } from './payer';
import type { Payment, Status } from './payment';
import { checkRefund, leftToRefund, type Refund, typedAmount } from './refund';

const createdAt = '2026-12-17T15:00:00.000Z';
const payer: Payer = { id: 'usr_1', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', createdAt };
const payment: Payment = {
  id: 'pay_1',
  payerId: 'usr_1',
  amountInCents: 2500,
  currency: 'EUR',
  status: 'SUCCEEDED',
  redirectUrl: 'https://pay/1',
  refundedInCents: 0,
  createdAt,
  updatedAt: createdAt,
};
const refund = (amountInCents: number, status: Status): Refund => ({
  id: `ref_${amountInCents}`,
  amountInCents,
  currency: 'EUR',
  status,
  requestedBy: 'admin@example.com',
  createdAt,
});

describe('leftToRefund', () => {
  it('is the whole payment when nothing was refunded', () => {
    expect(leftToRefund({ payment, payer, refunds: [] })).toBe(2500);
  });

  it('counts what is done and what has no result yet, not what failed', () => {
    const refunds = [refund(1000, 'SUCCEEDED'), refund(500, 'CREATED'), refund(900, 'FAILED')];
    expect(leftToRefund({ payment, payer, refunds })).toBe(1000);
  });

  it.each(['CREATED', 'FAILED'] as const)('is nothing for a payment %s', status => {
    expect(leftToRefund({ payment: { ...payment, status }, payer, refunds: [] })).toBe(0);
  });
});

describe('checkRefund', () => {
  it.each([
    ['0,01', { ok: true, cents: 1 }],
    ['10', { ok: true, cents: 1000 }],
    ['10,01', { ok: false, problem: 'aboveLeft' }],
    ['10000,01', { ok: false, problem: 'aboveLeft' }],
    ['0', { ok: false, problem: 'tooSmall' }],
    ['', { ok: false, problem: 'missing' }],
    ['dix', { ok: false, problem: 'invalid' }],
  ])('10,00 left, "%s" asked: %o', (typed, result) => {
    expect(checkRefund(typed, 1000)).toEqual(result);
  });
});

it.each([
  [1, '0,01'],
  [29, '0,29'],
  [2500, '25,00'],
  [1_000_000, '10000,00'],
])('%i cents are typed "%s", and read back the same', (cents, typed) => {
  expect(typedAmount(cents)).toBe(typed);
  expect(checkRefund(typed, cents)).toEqual({ ok: true, cents });
});
