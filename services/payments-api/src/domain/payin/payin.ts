import type { PayerId } from '../payer/value-objects.js';
import { DomainError } from '../shared/domain-error.js';
import type { Money, PayinId } from './value-objects.js';

export type PayinStatus = 'CREATED' | 'SUCCEEDED' | 'FAILED';

/** Entity: one card payment of a payer, known at Mangopay as a Card Web PayIn. */
export interface Payin {
  readonly id: PayinId;
  readonly payerId: PayerId;
  readonly providerPayinId: string;
  readonly amount: Money;
  readonly status: PayinStatus;
  /** Mangopay ResultCode, only when the status is FAILED. */
  readonly failureCode?: string;
  readonly returnUrl: string;
  readonly redirectUrl: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** How Mangopay ended a pay-in. */
export type PayinOutcome =
  { readonly status: 'SUCCEEDED' } | { readonly status: 'FAILED'; readonly failureCode?: string };

/** Every allowed change of status; anything else is refused. SUCCEEDED and FAILED are final. */
const TRANSITIONS: Readonly<Record<PayinStatus, readonly PayinStatus[]>> = {
  CREATED: ['SUCCEEDED', 'FAILED'],
  SUCCEEDED: [],
  FAILED: [],
};
const FAILURE_CODE = /^[0-9]{6}$/;

export type NewPayin = Omit<Payin, 'status' | 'failureCode' | 'updatedAt'>;

export function startPayin(payin: NewPayin): Payin {
  return { ...payin, status: 'CREATED', updatedAt: payin.createdAt };
}

export function settlePayin(payin: Payin, outcome: PayinOutcome, at: Date): Payin {
  if (!TRANSITIONS[payin.status].includes(outcome.status)) {
    throw new DomainError('payin-transition', `A pay-in cannot go from ${payin.status} to ${outcome.status}`);
  }
  if (outcome.status === 'FAILED' && outcome.failureCode !== undefined && !FAILURE_CODE.test(outcome.failureCode)) {
    throw new DomainError('payin-failure-code', 'A failure code has 6 digits');
  }
  if (at < payin.createdAt) throw new DomainError('payin-date', 'A pay-in cannot end before it starts');
  return { ...payin, ...outcome, updatedAt: at };
}
