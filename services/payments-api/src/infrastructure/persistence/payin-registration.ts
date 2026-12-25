import type { Payin } from '../../domain/payin/payin.js';

/** The stored pay-in when `candidate` is the same payment stored again; otherwise the provider is wrong. */
export function samePayin(stored: Payin, candidate: Payin): Payin {
  const same =
    stored.payerId === candidate.payerId &&
    stored.amount.value === candidate.amount.value &&
    stored.amount.currency === candidate.amount.currency;
  if (!same) throw new Error('Provider pay-in already linked to another payment');
  return stored;
}
