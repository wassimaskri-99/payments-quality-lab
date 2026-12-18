import type { Payer } from '../../domain/payer/payer.js';

/** The stored payer when `candidate` is the same person registered again; otherwise the provider is wrong. */
export function sameRegistration(stored: Payer, candidate: Payer): Payer {
  const same =
    stored.email === candidate.email &&
    stored.firstName === candidate.firstName &&
    stored.lastName === candidate.lastName;
  if (!same) throw new Error('Provider user already linked to another payer');
  return stored;
}
