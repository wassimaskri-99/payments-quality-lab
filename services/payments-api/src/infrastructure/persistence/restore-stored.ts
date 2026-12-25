import { DomainError } from '../../domain/shared/domain-error.js';

/**
 * Rebuilds an entity from stored data. Data the domain refuses is a corruption on our side: an ordinary error
 * (500, logged), not the DomainError that means "the caller sent something invalid" (400).
 */
export function restoreStored<T>(what: 'payer' | 'pay-in' | 'account' | 'refund', build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (error instanceof DomainError) throw new Error(`Stored ${what} is invalid (${error.rule})`);
    throw error;
  }
}
