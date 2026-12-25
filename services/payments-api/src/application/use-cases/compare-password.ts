import type { Password } from '../../domain/account/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { LoginAttempts } from '../ports/login-attempts.js';
import type { PasswordHasher } from '../ports/password-hasher.js';
import type { Clock } from '../ports/system.js';
import { sha256 } from './sha256.js';

export interface ComparePasswordDeps {
  readonly attempts: Pick<LoginAttempts, 'count' | 'forget'>;
  readonly hasher: Pick<PasswordHasher, 'verify'>;
  readonly clock: Clock;
}

const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60_000;

const hashOf = (email: string) => sha256(email.toLowerCase());

/**
 * The only way to compare a password with the one of an account: whatever the route, the attempts on one e-mail share one
 * limit.
 */
export class ComparePassword {
  constructor(private readonly deps: ComparePasswordDeps) {}

  /**
   * The attempt is counted when its turn comes, just before the work: before, simultaneous attempts would all be compared
   * first, and one that the busy hasher refuses, which tells nothing about the password, would count.
   */
  execute(email: string, password: Password, passwordHash: string | undefined): Promise<boolean> {
    return this.deps.hasher.verify(password, passwordHash, () => this.countAttempt(hashOf(email)));
  }

  /** The person has proved who they are. */
  forgetAttempts(email: string): Promise<void> {
    return this.deps.attempts.forget(hashOf(email));
  }

  private async countAttempt(emailHash: string): Promise<void> {
    const now = this.deps.clock.now();
    const { attempts, until } = await this.deps.attempts.count(emailHash, now, WINDOW_MS);
    if (attempts <= MAX_ATTEMPTS) return;
    const retryAfterSeconds = Math.ceil((until.getTime() - now.getTime()) / 1000);
    const message = 'Too many attempts for this e-mail, try again later';
    throw new ApplicationError('TOO_MANY_ATTEMPTS', message, { retryAfterSeconds });
  }
}
