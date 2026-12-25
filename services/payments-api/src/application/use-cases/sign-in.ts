import { type Account, isDisabled } from '../../domain/account/account.js';
import { LoginEmail, Password } from '../../domain/account/value-objects.js';
import { DomainError } from '../../domain/shared/domain-error.js';
import { ApplicationError } from '../application-error.js';
import type { OpenedSession, SignInCommand } from '../dto/session.dto.js';
import type { AccountRepository } from '../ports/account-repository.js';
import type { LoginAttempts } from '../ports/login-attempts.js';
import type { PasswordHasher } from '../ports/password-hasher.js';
import type { Clock } from '../ports/system.js';
import type { OpenSession } from './open-session.js';
import { sha256 } from './sha256.js';

export interface SignInDeps {
  readonly accounts: Pick<AccountRepository, 'findByEmail'>;
  readonly attempts: Pick<LoginAttempts, 'count' | 'forget'>;
  readonly hasher: Pick<PasswordHasher, 'verify'>;
  readonly openSession: Pick<OpenSession, 'execute'>;
  readonly clock: Clock;
  /** Resolves once the admins of the environment are stored: before, a removed one could still sign in. */
  readonly adminsUpToDate: () => Promise<void>;
}

const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60_000;

/** Use case: sign in. The answer never says whether the e-mail or the password is wrong, nor takes another time. */
export class SignIn {
  constructor(private readonly deps: SignInDeps) {}

  async execute(cmd: SignInCommand): Promise<OpenedSession> {
    await this.deps.adminsUpToDate();
    const attempted = sha256(cmd.email.toLowerCase());
    await this.countAttempt(attempted);
    const account = await this.findAccount(cmd.email);
    const recognised = await this.deps.hasher.verify(Password.typed(cmd.password), account?.passwordHash);
    const opened = account && recognised && !isDisabled(account) && (await this.deps.openSession.execute(account));
    if (!opened) throw new ApplicationError('INVALID_CREDENTIALS', 'Wrong e-mail or password');
    await this.deps.attempts.forget(attempted);
    return opened;
  }

  /** Before the password is compared: otherwise simultaneous attempts would all be compared first. */
  private async countAttempt(emailHash: string): Promise<void> {
    const now = this.deps.clock.now();
    const { attempts, until } = await this.deps.attempts.count(emailHash, now, WINDOW_MS);
    if (attempts <= MAX_ATTEMPTS) return;
    const retryAfterSeconds = Math.ceil((until.getTime() - now.getTime()) / 1000);
    const message = 'Too many attempts for this e-mail, try again later';
    throw new ApplicationError('TOO_MANY_ATTEMPTS', message, { retryAfterSeconds });
  }

  /** What is not an e-mail is the e-mail of nobody. */
  private async findAccount(email: string): Promise<Account | undefined> {
    try {
      return await this.deps.accounts.findByEmail(LoginEmail.parse(email));
    } catch (error) {
      if (error instanceof DomainError) return undefined;
      throw error;
    }
  }
}
