import type { Password } from '../../domain/account/value-objects.js';

/**
 * Turns passwords into hashes that cannot be turned back. Slow on purpose, so few run at once: rejects with
 * TOO_MANY_ATTEMPTS when too many are already waiting.
 */
export interface PasswordHasher {
  /** Another hash at each call. */
  hash(password: Password): Promise<string>;
  /** `hash` undefined = nobody to compare with: the same work, then false, so that the time tells nothing. */
  verify(password: Password, hash: string | undefined): Promise<boolean>;
}
