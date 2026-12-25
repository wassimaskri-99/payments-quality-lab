import { randomBytes } from 'node:crypto';
import type { OperationStatus, Payin, Refund, Session, User } from '@checkout-client/client';

export interface Account {
  readonly id: string;
  readonly role: Session['role'];
  /** Lower case. */
  readonly email: string;
  readonly hasPassword: (password: string) => boolean;
  readonly payer?: User;
  /** Idempotency-Key of its creation. */
  readonly key?: string;
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const newId = (prefix: string) =>
  `${prefix}_${[...randomBytes(12)].map(byte => LETTERS[byte % LETTERS.length]).join('')}`;

/** What the fake remembers: everything the API of this branch does not know yet. */
export const accounts: Account[] = [];
/** Token of the cookie -> account. */
export const sessions = new Map<string, Account>();
export const attempts = new Map<string, { count: number; readonly since: number }>();
/** Pay-ins made through the fake, the oldest first. Their state is read at the real API. */
export const payins: { readonly id: string; readonly payer: User }[] = [];
export type KeptRefund = Refund & { key: string };
export const refunds: KeptRefund[] = [];

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const amountOf = (payinId: string, statuses: readonly OperationStatus[]) =>
  sum(refunds.filter(r => r.payinId === payinId && statuses.includes(r.status)).map(({ amount }) => amount.value));

/** A refund without a result keeps its amount. */
export const leftOf = ({ id, amount }: Payin) => amount.value - amountOf(id, ['CREATED', 'SUCCEEDED']);

export function withRefunds(payin: Payin): Payin {
  const value = amountOf(payin.id, ['SUCCEEDED']);
  return value === 0 ? payin : { ...payin, refundedAmount: { value, currency: payin.amount.currency } };
}

/** `items` after the one named by the cursor. Items are never removed, so a cursor stays good. */
export function pageOf<T>(items: readonly T[], idOf: (item: T) => string, query: URLSearchParams) {
  const limit = Number(query.get('limit') ?? 20);
  const cursor = query.get('cursor');
  const start = cursor === null ? 0 : items.findIndex(item => idOf(item) === decoded(cursor)) + 1;
  const page = items.slice(start, start + limit);
  const last = page.at(-1);
  const more = last !== undefined && start + limit < items.length;
  return { items: page, ...(more && { nextCursor: Buffer.from(idOf(last)).toString('base64url') }) };
}

const decoded = (cursor: string) => Buffer.from(cursor, 'base64url').toString();
