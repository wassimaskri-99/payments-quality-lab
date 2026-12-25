import type { Password } from '../../domain/account/value-objects.js';

/**
 * Turns passwords into hashes that cannot be turned back. Slow on purpose, so few run at once: rejects with
 * TOO_MANY_ATTEMPTS when too many are already waiting.
 */
export interface PasswordHasher {
  /** Another hash at each call. */
  hash(password: Password): Promise<string>;
  verify(password: Password, hash: string): Promise<boolean>;
}
