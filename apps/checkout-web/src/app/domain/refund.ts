import { type AmountProblem, checkAmount } from './amount';
import type { Payer } from './payer';
import type { Currency, Payment, Status } from './payment';

export interface Refund {
  readonly id: string;
  readonly amountInCents: number;
  readonly currency: Currency;
  readonly status: Status;
  /** Why it failed: ResultCode of Mangopay. Absent when Mangopay refused the request itself. */
  readonly failureCode?: string | undefined;
  /** E-mail of the admin who asked for it. */
  readonly requestedBy: string;
  /** ISO 8601. */
  readonly createdAt: string;
}

/** A payment as an admin sees it. */
export interface PaymentRecord {
  readonly payment: Payment;
  readonly payer: Payer;
  /** The oldest first. */
  readonly refunds: readonly Refund[];
}

/** What can still be given back. A refund without a result counts: it may well be done. */
export function leftToRefund({ payment, refunds }: PaymentRecord): number {
  if (payment.status !== 'SUCCEEDED') return 0;
  const taken = refunds.filter(({ status }) => status !== 'FAILED');
  return taken.reduce((left, { amountInCents }) => left - amountInCents, payment.amountInCents);
}

export type RefundProblem = AmountProblem | 'aboveLeft';
export type RefundCheck =
  { readonly ok: true; readonly cents: number } | { readonly ok: false; readonly problem: RefundProblem };

export function checkRefund(rawAmount: string, leftInCents: number): RefundCheck {
  const checked = checkAmount(rawAmount);
  if (checked.ok) return checked.cents > leftInCents ? { ok: false, problem: 'aboveLeft' } : checked;
  return checked.problem === 'tooLarge' ? { ok: false, problem: 'aboveLeft' } : checked;
}

/** "10,00": an amount to put in a field, which `checkAmount` reads back. Never through a decimal number. */
export function typedAmount(cents: number): string {
  const digits = String(cents).padStart(3, '0');
  return `${digits.slice(0, -2)},${digits.slice(-2)}`;
}
