import type { AccountId, LoginEmail } from '../account/value-objects.js';
import type { Payin } from '../payin/payin.js';
import type { Money, PayinId } from '../payin/value-objects.js';
import { DomainError } from '../shared/domain-error.js';
import { notBefore } from '../shared/not-before.js';

declare const brand: unique symbol;
export type RefundId = string & { readonly [brand]: 'RefundId' };
export type RefundStatus = 'CREATED' | 'SUCCEEDED' | 'FAILED';

const REFUND_ID = /^ref_[a-z0-9]{12}$/;
export const RefundId = {
  parse(raw: string): RefundId {
    if (!REFUND_ID.test(raw)) throw new DomainError('refund-id-format', 'Invalid refund id');
    return raw as RefundId;
  },
};

/** Entity: money given back on a pay-in. Exists before Mangopay is asked, so that it is never asked twice (docs/adr/0015). */
export interface Refund {
  readonly id: RefundId;
  readonly payinId: PayinId;
  readonly amount: Money;
  /** CREATED = the result is not known, or Mangopay is still working: its amount stays reserved. */
  readonly status: RefundStatus;
  /** Mangopay ResultCode, only when the status is FAILED. */
  readonly failureCode?: string;
  /** undefined = Mangopay has not answered, or has refused the request itself. */
  readonly providerRefundId?: string;
  /** Idempotency-Key of the admin's request. */
  readonly requestKey: string;
  readonly requestedBy: { readonly accountId: AccountId; readonly email: LoginEmail };
  /** X-Request-Id of the admin's request: its event carries it. */
  readonly requestId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What Mangopay says of a refund that it knows; without a result, it is still working. */
export interface ProviderRefund {
  readonly providerRefundId: string;
  readonly result?: RefundResult;
}
export type RefundResult =
  { readonly status: 'SUCCEEDED' } | { readonly status: 'FAILED'; readonly failureCode?: string };

/** What Mangopay shows of a refund when we only have its id: enough to find ours, if there is one. */
export interface RefundAtProvider extends ProviderRefund {
  readonly providerPayinId: string;
  /** Not a Money: a refund made elsewhere follows none of our limits. */
  readonly amount: { readonly value: number; readonly currency: string };
  /** The refund of ours it was asked for; 'unnamed' = asked by us, before we said for which one; undefined = maybe not by us. */
  readonly madeFor?: RefundId | 'unnamed';
}

/** 'undecided' = it may be one of these, and guessing could record it twice or lose another one. */
export type RefundMatch =
  | { readonly kind: 'one'; readonly refund: Refund }
  | { readonly kind: 'undecided'; readonly suspects: readonly Refund[] }
  | { readonly kind: 'none' };

export type NewRefund = Omit<Refund, 'status' | 'failureCode' | 'providerRefundId' | 'updatedAt'>;

export const requestRefund = (refund: NewRefund): Refund => ({
  ...refund,
  status: 'CREATED',
  updatedAt: refund.createdAt,
});

/** Why this amount cannot be given back; `others` = all the refunds of the pay-in. undefined = it can. */
export function refundObstacle(
  payin: Payin,
  others: readonly Refund[],
  amount: Money,
): 'PAYIN_NOT_REFUNDABLE' | 'REFUND_EXCEEDS_PAYIN' | undefined {
  if (payin.status !== 'SUCCEEDED') return 'PAYIN_NOT_REFUNDABLE';
  const tooMuch = reservedCents(others) + amount.value > payin.amount.value;
  return amount.currency !== payin.amount.currency || tooMuch ? 'REFUND_EXCEEDS_PAYIN' : undefined;
}

/** Given back, or maybe given back: only a refund that failed frees its amount. */
const reservedCents = (refunds: readonly Refund[]): number =>
  refunds.filter(({ status }) => status !== 'FAILED').reduce((sum, { amount }) => sum + amount.value, 0);

/** Mangopay forgets an Idempotency-Key after 24 hours: the same request would then be a second refund. */
export const ASKED_AGAIN_FOR_MS = 23 * 3_600_000;

/** Whether asking Mangopay for it (again) can only give this one refund. */
export const canBeAsked = ({ status, providerRefundId, createdAt }: Refund, now: Date): boolean =>
  status === 'CREATED' && providerRefundId === undefined && now.getTime() - createdAt.getTime() <= ASKED_AGAIN_FOR_MS;

const FAILURE_CODE = /^[0-9]{6}$/;

/** The refund with what Mangopay says of it. SUCCEEDED and FAILED are final, and the id of Mangopay never changes. */
export function acknowledgeRefund(refund: Refund, { providerRefundId, result }: ProviderRefund, at: Date): Refund {
  checkRunning(refund);
  if ((refund.providerRefundId ?? providerRefundId) !== providerRefundId) {
    throw new DomainError('refund-provider-id', 'A refund cannot become another refund of the provider');
  }
  if (result?.status === 'FAILED' && result.failureCode !== undefined && !FAILURE_CODE.test(result.failureCode)) {
    throw new DomainError('refund-failure-code', 'A failure code has 6 digits');
  }
  return { ...refund, providerRefundId, ...result, updatedAt: notBefore(refund.createdAt, at) };
}

/** Mangopay has refused the request itself: no money moves, now or later. */
export function refuseRefund(refund: Refund, at: Date): Refund {
  checkRunning(refund);
  return { ...refund, status: 'FAILED', updatedAt: notBefore(refund.createdAt, at) };
}

function checkRunning({ status }: Refund): void {
  if (status !== 'CREATED') throw new DomainError('refund-transition', `A refund that is ${status} does not change`);
}

/** Which of the `refunds` of its pay-in is this one? */
export function matchRefund(found: RefundAtProvider, refunds: readonly Refund[]): RefundMatch {
  const known = refunds.find(({ providerRefundId }) => providerRefundId === found.providerRefundId);
  if (known) return { kind: 'one', refund: known };
  const { madeFor } = found;
  const waiting = refunds.filter(refund => isWaitingFor(refund, found));
  const isNamed = madeFor !== undefined && madeFor !== 'unnamed';
  const suspects = isNamed
    ? refunds.filter(({ id }) => id === madeFor)
    : waiting.length > 0
      ? waiting
      : refused(found, refunds);
  const [suspect, ...others] = suspects;
  if (!suspect) return { kind: 'none' };
  const isSure = madeFor !== undefined && others.length === 0 && waiting.includes(suspect);
  return isSure ? { kind: 'one', refund: suspect } : { kind: 'undecided', suspects };
}

/** Asked by us, and nothing waits for it: maybe one that we hold as refused. Never sure, so never settled. */
const refused = (found: RefundAtProvider, refunds: readonly Refund[]): readonly Refund[] =>
  found.madeFor === 'unnamed'
    ? refunds.filter(refund => refund.status === 'FAILED' && hasNoIdAndAmountOf(found, refund))
    : [];

/** Its answer was lost, and it has this amount. */
const isWaitingFor = (refund: Refund, found: RefundAtProvider): boolean =>
  refund.status === 'CREATED' && hasNoIdAndAmountOf(found, refund);

const hasNoIdAndAmountOf = (found: RefundAtProvider, { providerRefundId, amount }: Refund): boolean =>
  providerRefundId === undefined && amount.value === found.amount.value && amount.currency === found.amount.currency;
