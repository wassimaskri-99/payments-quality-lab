import type { Payer } from '../../domain/payer/payer.js';
import { DomainError } from '../../domain/shared/domain-error.js';

/**
 * Rebuilds a payer from stored data. Data the domain refuses is a corruption on our side: an ordinary error
 * (500, logged), not the DomainError that means "the caller sent something invalid" (400).
 */
export function restorePayer(build: () => Payer): Payer {
  try {
    return build();
  } catch (error) {
    if (error instanceof DomainError) throw new Error(`Stored payer is invalid (${error.rule})`);
    throw error;
  }
}
