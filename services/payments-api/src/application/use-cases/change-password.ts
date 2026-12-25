import type { UserAccount } from '../../domain/account/account.js';
import { Password } from '../../domain/account/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { ChangePasswordCommand } from '../dto/account.dto.js';
import type { PasswordHasher } from '../ports/password-hasher.js';
import type { SessionRepository } from '../ports/session-repository.js';
import type { Clock } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import type { ComparePassword } from './compare-password.js';
import { sha256 } from './sha256.js';

export interface ChangePasswordDeps {
  readonly sessions: Pick<SessionRepository, 'find'>;
  readonly unitOfWork: UnitOfWork;
  readonly comparePassword: Pick<ComparePassword, 'execute' | 'forgetAttempts'>;
  readonly hasher: Pick<PasswordHasher, 'hash'>;
  readonly clock: Clock;
}

const wrongPassword = () => new ApplicationError('INVALID_CREDENTIALS', 'Wrong current password');

/**
 * Use case: a user gets another password (docs/adr/0014-accounts-sessions-authorisation.md). The current one is asked, so that a
 * session left open is not enough; it counts as an attempt to sign in. The other sessions are closed in the same unit of work:
 * whoever knew the old password is out. This session stays open.
 */
export class ChangePassword {
  constructor(private readonly deps: ChangePasswordDeps) {}

  async execute({ token, currentPassword, newPassword }: ChangePasswordCommand): Promise<void> {
    const { comparePassword, hasher } = this.deps;
    const tokenHash = sha256(token);
    const user = await this.userOf(tokenHash);
    const chosen = Password.choose(newPassword);
    const recognised = await comparePassword.execute(user.email, Password.typed(currentPassword), user.passwordHash);
    if (!recognised) throw wrongPassword();
    await this.replace(user, await hasher.hash(chosen), tokenHash);
    await comparePassword.forgetAttempts(user.email);
  }

  private async userOf(tokenHash: string): Promise<UserAccount> {
    const found = await this.deps.sessions.find(tokenHash, this.deps.clock.now());
    if (!found) throw new ApplicationError('UNAUTHENTICATED', 'Sign in first'); // over since the request came in
    const { account } = found;
    if (account.role === 'user') return account;
    throw new ApplicationError('FORBIDDEN', 'The password of an admin comes from the environment');
  }

  private replace(user: UserAccount, passwordHash: string, tokenHash: string): Promise<void> {
    return this.deps.unitOfWork.run(async ({ accounts, sessions }) => {
      // changed by another call meanwhile: what was compared is not the current password any more
      if (!(await accounts.changePassword(user, passwordHash))) throw wrongPassword();
      await sessions.closeAllOf(user.id, tokenHash);
    });
  }
}
