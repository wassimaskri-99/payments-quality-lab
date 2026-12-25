import type { Password } from '../../domain/account/value-objects.js';

/**
 * Turns passwords into hashes that cannot be turned back. Slow on purpose, so few run at once: rejects with
 * TOO_MANY_ATTEMPTS when too many are already waiting.
 */
export interface PasswordHasher {
  /** Another hash at each call. */
  hash(password: Password): Promise<string>;
  /**
   * `hash` undefined = nobody to compare with: the same work, then false, so that the time tells nothing. `onTurn` runs just
   * before the work, never for a call that is refused; when it fails, nothing is compared and its error is the answer.
   */
  verify(password: Password, hash: string | undefined, onTurn: () => Promise<void>): Promise<boolean>;
}
